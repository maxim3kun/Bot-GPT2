import { InsufficientCoinsError } from "./casino-store.js";

export type CasinoShopPurchaseState = "pending" | "refund_pending" | "owned" | "rejected";

export type CasinoShopSettlementResult =
  | { status: "purchased" }
  | { status: "insufficient"; balance: number }
  | { status: "role_failed_refunded" }
  | { status: "refund_pending" };

export async function settleCasinoShopPurchase(options: {
  startingState: "pending" | "refund_pending";
  debit: () => Promise<unknown>;
  grantRole: () => Promise<void>;
  markInsufficient: () => Promise<boolean>;
  markRefundPending: () => Promise<boolean>;
  refund: () => Promise<unknown>;
  markRejected: () => Promise<boolean>;
  markOwned: () => Promise<boolean>;
  getState: () => Promise<CasinoShopPurchaseState | null>;
}): Promise<CasinoShopSettlementResult> {
  const completeRefund = async (): Promise<CasinoShopSettlementResult> => {
    try {
      await options.refund();
      if (!await options.markRejected() && await options.getState() !== "rejected") {
        return { status: "refund_pending" };
      }
      return { status: "role_failed_refunded" };
    } catch {
      return { status: "refund_pending" };
    }
  };

  if (options.startingState === "refund_pending") return completeRefund();

  try {
    await options.debit();
  } catch (error) {
    if (error instanceof InsufficientCoinsError) {
      await options.markInsufficient();
      return { status: "insufficient", balance: error.balance };
    }
    throw error;
  }

  try {
    await options.grantRole();
  } catch {
    try {
      if (!await options.markRefundPending()) {
        const state = await options.getState();
        if (state === "owned") return { status: "purchased" };
        if (state === "rejected") return { status: "role_failed_refunded" };
        if (state !== "refund_pending") return { status: "refund_pending" };
      }
    } catch {
      return { status: "refund_pending" };
    }
    return completeRefund();
  }

  if (!await options.markOwned() && await options.getState() !== "owned") {
    throw new Error("Could not record the casino shop purchase.");
  }
  return { status: "purchased" };
}
