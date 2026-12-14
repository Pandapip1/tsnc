export const mapPool = async <A, B>(
  items: readonly A[],
  workers: number,
  work: (item: A, index: number) => Promise<B>,
): Promise<readonly B[]> => {
  const results: B[] = new Array(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await work(items[index] as A, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, items.length) }, lane));
  return results;
};
