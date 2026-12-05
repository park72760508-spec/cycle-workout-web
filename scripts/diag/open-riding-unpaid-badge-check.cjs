// node scripts/diag/open-riding-unpaid-badge-check.cjs — 달력 ₩ 배지 날짜(본인 미입금·주최자 미수) 자체 점검
const assert = require("assert");
const src = require("fs").readFileSync(__dirname + "/../../assets/js/openRiding/OpenRidingScreens.jsx", "utf8");
const pick = (name) => { const i = src.indexOf("function " + name + "("); return src.slice(i, src.indexOf("\n}", i) + 2); };
const fn = new Function(["pad2", "dateKey", "openRidingRoundUpTo10", "computeOpenRidingSettlementBreakdown", "openRidingUnpaidSettlementDateKeys"].map(pick).join("\n") + "\nreturn openRidingUnpaidSettlementDateKeys;")();
const ride = (day, paidUids, extra) => ({ hostUserId: "h", participants: ["h", "a", "b"], date: { toDate: () => new Date(2026, 11, day) },
  settlement: { items: [{ amount: 3000, participantUids: ["h", "a", "b"] }], paidUids }, ...extra });
const rides = [ride(1, ["a"]), ride(2, ["a", "b"]), ride(20, []), ride(3, [], { rideStatus: "cancelled" })];
const keys = (uid) => [...fn(rides.slice(), uid, "2026-12-05")].sort();
assert.deepStrictEqual(keys("a"), ["2026-12-20"]); // 참가자: 본인 미입금만
assert.deepStrictEqual(keys("b"), ["2026-12-01", "2026-12-20"]);
const host = [...fn([ride(1, ["h", "a"]), ride(2, ["h", "a", "b"]), ride(20, ["h"])], "h", "2026-12-05")];
assert.deepStrictEqual(host, ["2026-12-01"]); // 주최자: 지난 모임에 미수 참가자가 남은 날만
console.log("OK");
