#!/usr/bin/env python3
"""Fetch a watchlist snapshot through AKShare (Eastmoney).

Protocol: one JSON object on stdout, diagnostics on stderr.
  {"collectedAt": "...+08:00", "calendarChecked": bool, "tradingDay": bool | null,
   "quotes": [{"symbol", "name", "lastPrice", "previousClose"}],
   "failures": [{"symbol", "message"}]}

The source provides no per-quote timestamp, so TS labels collectedAt as the
collection time. This script only retrieves and normalizes data; rendering,
validation and session wording live in TypeScript.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import re
import sys
from datetime import date, datetime
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo("Asia/Shanghai")
SYMBOL = re.compile(r"^\d{6}\.(SH|SZ)$")
MAX_SYMBOLS = 30
NAME_KEYS = {"最新", "昨收"}


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(1)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--symbols", required=True, help="Comma-separated codes like 600000.SH")
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()
    symbols = [item.strip().upper() for item in args.symbols.split(",") if item.strip()]
    if not symbols:
        parser.error("--symbols is empty")
    if len(symbols) > MAX_SYMBOLS:
        parser.error(f"at most {MAX_SYMBOLS} symbols")
    if len(set(symbols)) != len(symbols):
        parser.error("duplicate symbols")
    for symbol in symbols:
        if not SYMBOL.match(symbol):
            parser.error(f"unsupported symbol {symbol}")
    if args.workers < 1 or args.workers > 8:
        parser.error("--workers must be between 1 and 8")
    args.symbols = symbols
    return args


def iso(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds")


def trade_calendar(ak) -> tuple[bool, bool | None]:
    """Return (calendarChecked, isTradingDay). A calendar outage must not block quotes."""
    try:
        frame = ak.calendar_trade_date_hist_sina()
        days = {value if isinstance(value, date) else date.fromisoformat(str(value)[:10]) for value in frame["trade_date"]}
        return True, datetime.now(SHANGHAI).date() in days
    except Exception as error:  # best effort only
        print(f"calendar unavailable: {type(error).__name__}: {error}"[:300], file=sys.stderr)
        return False, None


def name_map(ak) -> dict[str, str]:
    try:
        frame = ak.stock_info_a_code_name()
        return {str(code).zfill(6): str(name) for code, name in zip(frame["code"], frame["name"])}
    except Exception as error:  # names are cosmetic; the code is still printed
        print(f"name map unavailable: {type(error).__name__}: {error}"[:300], file=sys.stderr)
        return {}


def number(value: object) -> float:
    try:
        parsed = float(str(value).replace(",", ""))
    except (TypeError, ValueError):
        raise ValueError("no numeric quote") from None
    if parsed != parsed or parsed <= 0:  # NaN or non-positive
        raise ValueError("no valid price")
    return parsed


def fetch_one(ak, symbol: str, names: dict[str, str]) -> dict:
    code = symbol.split(".")[0]
    frame = ak.stock_bid_ask_em(symbol=code)
    values = {str(item).strip(): value for item, value in zip(frame["item"], frame["value"])}
    missing = NAME_KEYS - values.keys()
    if missing:
        raise ValueError(f"missing fields: {','.join(sorted(missing))}")
    return {
        "symbol": symbol,
        "name": names.get(code) or code,
        "lastPrice": number(values["最新"]),
        "previousClose": number(values["昨收"]),
    }


def main() -> None:
    args = parse_args()
    try:
        import akshare as ak
    except ImportError as error:
        fail(f"akshare is not installed for this interpreter: {error}")

    collected_at = datetime.now(SHANGHAI)
    calendar_checked, trading_day = trade_calendar(ak)
    names = name_map(ak)
    quotes: list[dict] = []
    failures: list[dict] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(fetch_one, ak, symbol, names): symbol for symbol in args.symbols}
        for future in concurrent.futures.as_completed(futures):
            symbol = futures[future]
            try:
                quotes.append(future.result())
            except Exception as error:  # one symbol must not abort the batch
                failures.append({"symbol": symbol, "message": f"{type(error).__name__}: {error}"[:200]})
    order = {symbol: index for index, symbol in enumerate(args.symbols)}
    quotes.sort(key=lambda row: order[row["symbol"]])
    failures.sort(key=lambda row: order[row["symbol"]])
    json.dump(
        {
            "collectedAt": iso(collected_at),
            "calendarChecked": calendar_checked,
            "tradingDay": trading_day,
            "quotes": quotes,
            "failures": failures,
        },
        sys.stdout, ensure_ascii=False, separators=(",", ":"),
    )
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
