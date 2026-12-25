export const slow = [{ name: "slow", post: () => new Promise<void>(resolve => setTimeout(resolve, 15)) }];
