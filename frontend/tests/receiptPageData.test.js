import test from "node:test";
import assert from "node:assert/strict";
import { groupReceiptHistoryByIssueMonth, loadReceiptHistory, loadReceiptMonths, mergeReceiptHistory } from "../src/services/receiptPageData.js";

test("competencies and history load independently, and failed competency loading can be retried", async () => {
  let monthAttempts = 0;
  const dataApi = {
    get: async (path) => {
      if (path === "/months") {
        monthAttempts += 1;
        if (monthAttempts === 1) throw new Error("months unavailable");
        return { data: [{ id: 1, year: 2025, month: 1 }, { id: 2, year: 2026, month: 2 }] };
      }
      if (path === "/receipts") return { data: [{ id: 8 }] };
      throw new Error(`Unexpected path: ${path}`);
    },
  };

  const [monthsResult, historyResult] = await Promise.allSettled([
    loadReceiptMonths(dataApi),
    loadReceiptHistory(dataApi),
  ]);
  assert.equal(monthsResult.status, "rejected");
  assert.deepEqual(historyResult, { status: "fulfilled", value: [{ id: 8 }] });
  assert.deepEqual(await loadReceiptMonths(dataApi), [
    { id: 2, year: 2026, month: 2 },
    { id: 1, year: 2025, month: 1 },
  ]);
});

test("history can be retried after failure without coupling it to competencies", async () => {
  let historyAttempts = 0;
  const dataApi = {
    get: async (path) => {
      if (path === "/months") return { data: [{ id: 1, year: 2026, month: 1 }] };
      if (path === "/receipts") {
        historyAttempts += 1;
        if (historyAttempts === 1) throw new Error("history unavailable");
        return { data: [{ id: 9 }] };
      }
      throw new Error(`Unexpected path: ${path}`);
    },
  };

  const [monthsResult, historyResult] = await Promise.allSettled([
    loadReceiptMonths(dataApi),
    loadReceiptHistory(dataApi),
  ]);
  assert.deepEqual(monthsResult, { status: "fulfilled", value: [{ id: 1, year: 2026, month: 1 }] });
  assert.equal(historyResult.status, "rejected");
  assert.deepEqual(await loadReceiptHistory(dataApi), [{ id: 9 }]);
});

test("a history refresh preserves receipts emitted while its request was pending", () => {
  assert.deepEqual(
    mergeReceiptHistory([{ id: 10 }, { id: "11" }], [{ id: 10 }, { id: 9 }]),
    [{ id: "11" }, { id: 10 }, { id: 9 }],
  );
});

test("groups issue months in Sao Paulo timezone and totals monetary cents", () => {
  const groups = groupReceiptHistoryByIssueMonth([
    { id: 1, issued_at: "2026-04-01T12:00:00.000Z", amount_received: "10.10" },
    { id: 2, issued_at: "2026-04-12T12:00:00.000Z", amount_received: "0.20" },
    { id: 3, issued_at: "2026-03-31T23:30:00.000-03:00", amount_received: "5.00" },
  ]);

  assert.deepEqual(groups.map(({ key, count, totalCents, receipts }) => ({ key, count, totalCents, ids: receipts.map(({ id }) => id) })), [
    { key: "2026-04", count: 2, totalCents: 1030, ids: [1, 2] },
    { key: "2026-03", count: 1, totalCents: 500, ids: [3] },
  ]);
});
