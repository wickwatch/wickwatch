import type { StatisticsDeal } from "./statistics";
import { dealResult } from "./money";
import { dealR } from "./risk";
import { zonedParts } from "./trading-day";

export interface CsvOptions {
  /** IANA time zone of the times in the file. */
  timeZone: string;
  /** Decimal comma, and so a semicolon between the fields, as spreadsheets expect it in e.g. German. */
  decimalComma?: boolean;
}

const COLUMNS = [
  "closed_at",
  "opened_at",
  "time_zone",
  "account",
  "account_name",
  "instance",
  "algo",
  "symbol",
  "side",
  "volume",
  "entry_price",
  "initial_stop_loss",
  "exit_price",
  "gross",
  "commission",
  "swap",
  "net",
  "currency",
  "r",
  "label",
  "position_id",
  "deal_id",
  "tags",
  "note",
] as const;

/** Closed trades as a CSV file, one line per deal that changed the balance, so `net` adds up to the statistics' net. */
export function dealsCsv(items: readonly StatisticsDeal[], { timeZone, decimalComma = false }: CsvOptions): string {
  const separator = decimalComma ? ";" : ",";
  const pad = (n: number, length = 2) => String(n).padStart(length, "0");
  const time = (iso: string | undefined) => {
    if (iso === undefined) return "";
    const p = zonedParts(new Date(iso), timeZone);
    return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
  };
  const number = (value: number | undefined) =>
    value === undefined ? "" : decimalComma ? String(value).replace(".", ",") : String(value);
  const text = (value: string | undefined) => {
    if (value === undefined) return "";
    // Labels come from bots and brokers: a spreadsheet must not run one as a formula.
    // Also after a separator within the text: a spreadsheet may split at another one than this file uses.
    const safe = value.replace(/(^|[,;\t\r\n])([\s"]*)(?=[=+\-@])/g, "$1$2'");
    return /[",;\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  const line = ({ deal, account, instance, algo, tags, note }: StatisticsDeal) => {
    const fields: Record<(typeof COLUMNS)[number], string> = {
      closed_at: time(deal.time),
      opened_at: time(deal.openedAt),
      time_zone: text(timeZone),
      account: text(account.number),
      account_name: text(account.displayName),
      instance: text(instance),
      algo: text(algo),
      symbol: text(deal.symbol),
      side: deal.side,
      volume: number(deal.volume),
      entry_price: number(deal.entryPrice),
      initial_stop_loss: number(deal.initialStopLoss),
      exit_price: number(deal.price),
      gross: number(deal.pnl),
      commission: number(deal.commission),
      swap: number(deal.swap),
      net: number(dealResult(deal)),
      currency: text(account.currency),
      r: number(dealR(deal)),
      label: text(deal.label),
      position_id: text(deal.positionId),
      deal_id: text(deal.id),
      // No tag has a comma.
      tags: text(tags?.join(", ")),
      note: text(note),
    };
    return COLUMNS.map((column) => fields[column]).join(separator);
  };
  const lines = items
    .filter(({ deal }) => deal.pnl !== 0 || dealResult(deal) !== 0)
    .sort((a, b) => a.deal.time.localeCompare(b.deal.time))
    .map(line);
  // The byte order mark tells spreadsheets that the file is UTF-8.
  return `\uFEFF${[COLUMNS.join(separator), ...lines].join("\r\n")}\r\n`;
}
