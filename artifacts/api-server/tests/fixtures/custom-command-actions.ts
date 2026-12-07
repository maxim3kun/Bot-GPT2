export const fixture = {
  dispatches: [] as Array<{ action: unknown; language: string }>,
  reset() {
    this.dispatches = [];
  },
};
