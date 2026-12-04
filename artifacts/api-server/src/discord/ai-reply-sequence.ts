export async function sendReplySequence<TPayload, TResult>(
  payloads: readonly TPayload[],
  send: (payload: TPayload) => Promise<TResult>,
): Promise<{ sent: TResult[]; complete: boolean }> {
  const sent: TResult[] = [];
  for (const payload of payloads) {
    try {
      sent.push(await send(payload));
    } catch (error) {
      if (sent.length === 0) throw error;
      return { sent, complete: false };
    }
  }
  return { sent, complete: true };
}
