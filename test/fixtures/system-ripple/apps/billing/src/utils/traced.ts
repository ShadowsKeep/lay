export const traced = async <T>(name: string, handler: () => Promise<T>): Promise<T> => {
  console.log(name);
  return handler();
};

export const pause = (ms: number) =>
  new Promise<void>((resolve, reject) => {
    if (ms < 0) reject(new Error('negative'));
    setTimeout(resolve, ms);
  });
