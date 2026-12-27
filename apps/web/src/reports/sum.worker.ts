self.onmessage = ({ data }: MessageEvent<number[]>) => {
  let total = 0;
  for (const cents of data) {
    if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(total + cents)) {
      throw new Error('Amounts and totals must be safe integer cents.');
    }
    total += cents;
  }
  self.postMessage(total);
};
