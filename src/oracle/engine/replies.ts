type Replies = {
  readonly send: (reply: unknown) => void;
  readonly sent: () => Promise<void>;
};

export const createReplies = (): Replies => {
  const stdout = Bun.stdout.writer();
  let sending = Promise.resolve();

  return {
    send: (reply) => {
      sending = sending.then(async () => {
        await stdout.write(`${JSON.stringify(reply)}\n`);
        await stdout.flush();
      });
    },
    sent: () => sending,
  };
};
