import assert from "node:assert/strict";
import test from "node:test";
import {
  validateCasinoShopRole,
  validateCasinoTipAmount,
  validateShopPrice,
} from "../src/discord/casino-shop.js";
import {
  settleCasinoShopPurchase,
  type CasinoShopPurchaseState,
} from "../src/discord/casino-shop-logic.js";
import { InsufficientCoinsError } from "../src/discord/casino-store.js";

function shopRole(options: {
  id?: string;
  managed?: boolean;
  permissionBits?: bigint;
  position?: number;
} = {}) {
  return {
    id: options.id ?? "cosmetic-role",
    managed: options.managed ?? false,
    permissions: { bitfield: options.permissionBits ?? 0n },
    position: options.position ?? 2,
  } as Parameters<typeof validateCasinoShopRole>[0];
}

test("shop accepts only permission-free roles beneath the bot", () => {
  assert.equal(validateCasinoShopRole(shopRole(), "guild", 5), null);
  assert.match(validateCasinoShopRole(shopRole({ id: "guild" }), "guild", 5) ?? "", /@everyone/);
  assert.match(validateCasinoShopRole(shopRole({ managed: true }), "guild", 5) ?? "", /géré/);
  assert.match(validateCasinoShopRole(shopRole({ permissionBits: 1n }), "guild", 5) ?? "", /sans permission/);
  assert.match(validateCasinoShopRole(shopRole({ position: 5 }), "guild", 5) ?? "", /sous le rôle/);
});

test("coin shop prices and tips enforce their configured bounds", () => {
  assert.equal(validateShopPrice(1), null);
  assert.equal(validateShopPrice(100_000), null);
  assert.ok(validateShopPrice(0));
  assert.ok(validateShopPrice(100_001));
  assert.equal(validateCasinoTipAmount(1), null);
  assert.equal(validateCasinoTipAmount(5_000), null);
  assert.ok(validateCasinoTipAmount(0));
  assert.ok(validateCasinoTipAmount(5_001));
});

test("a failed role grant refunds exactly once and resumes only the refund", async () => {
  let balance = 100;
  let state: CasinoShopPurchaseState = "pending";
  let grantCalls = 0;
  let refundCalls = 0;
  let debitApplied = false;
  let refundApplied = false;

  const base = {
    debit: async () => {
      if (!debitApplied) {
        if (balance < 40) throw new InsufficientCoinsError(balance);
        balance -= 40;
        debitApplied = true;
      }
    },
    grantRole: async () => {
      grantCalls += 1;
      throw new Error("Discord role hierarchy rejected the grant");
    },
    markInsufficient: async () => {
      state = "rejected";
      return true;
    },
    markRefundPending: async () => {
      if (state !== "pending") return false;
      state = "refund_pending";
      return true;
    },
    refund: async () => {
      refundCalls += 1;
      if (!refundApplied && refundCalls === 1) throw new Error("temporary database error");
      if (!refundApplied) {
        balance += 40;
        refundApplied = true;
      }
    },
    markRejected: async () => {
      if (state !== "refund_pending") return false;
      state = "rejected";
      return true;
    },
    markOwned: async () => {
      state = "owned";
      return true;
    },
    getState: async () => state,
  };

  assert.deepEqual(await settleCasinoShopPurchase({
    ...base,
    startingState: "pending",
  }), { status: "refund_pending" });
  assert.equal(balance, 60);
  assert.equal(state, "refund_pending");

  assert.deepEqual(await settleCasinoShopPurchase({
    ...base,
    startingState: "refund_pending",
    debit: async () => { throw new Error("refund recovery must not debit"); },
    grantRole: async () => { throw new Error("refund recovery must not grant"); },
  }), { status: "role_failed_refunded" });
  assert.equal(balance, 100);
  assert.equal(state, "rejected");
  assert.equal(grantCalls, 1);
  assert.equal(refundCalls, 2);
});

test("insufficient balance never calls Discord role assignment", async () => {
  let grantCalls = 0;
  const result = await settleCasinoShopPurchase({
    startingState: "pending",
    debit: async () => { throw new InsufficientCoinsError(12); },
    grantRole: async () => { grantCalls += 1; },
    markInsufficient: async () => true,
    markRefundPending: async () => true,
    refund: async () => undefined,
    markRejected: async () => true,
    markOwned: async () => true,
    getState: async () => null,
  });
  assert.deepEqual(result, { status: "insufficient", balance: 12 });
  assert.equal(grantCalls, 0);
});
