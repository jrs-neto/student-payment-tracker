export async function loadReceiptMonths(dataApi) {
  const response = await dataApi.get("/months");
  const months = Array.isArray(response.data) ? [...response.data] : [];
  return months.sort((a, b) => Number(b.year) - Number(a.year) || Number(b.month) - Number(a.month));
}

export async function loadReceiptHistory(dataApi) {
  const response = await dataApi.get("/receipts");
  return Array.isArray(response.data) ? response.data : [];
}

export function mergeReceiptHistory(existing, loaded) {
  const loadedIds = new Set(loaded.map((receipt) => String(receipt.id)));
  const notYetLoaded = existing.filter((receipt) => !loadedIds.has(String(receipt.id)));
  return [...notYetLoaded, ...loaded];
}

function issueMonth(receipt) {
  const rawDate = receipt.issued_at || receipt.created_at;
  if (!rawDate) return { key: "unknown", label: "Data de emissão desconhecida" };
  const date = new Date(rawDate);
  if (Number.isNaN(date.getTime())) return { key: "unknown", label: "Data de emissão desconhecida" };
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const labelDate = new Date(Date.UTC(Number(year), Number(month) - 1, 15));
  return {
    key: `${year}-${month}`,
    label: new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(labelDate),
  };
}

function amountToCents(value) {
  const match = String(value ?? "0").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return 0;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export function groupReceiptHistoryByIssueMonth(receipts) {
  const groups = new Map();
  for (const receipt of receipts) {
    const month = issueMonth(receipt);
    if (!groups.has(month.key)) groups.set(month.key, { ...month, receipts: [], totalCents: 0 });
    const group = groups.get(month.key);
    group.receipts.push(receipt);
    group.totalCents += amountToCents(receipt.amount_received);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, count: group.receipts.length }))
    .sort((a, b) => b.key.localeCompare(a.key));
}
