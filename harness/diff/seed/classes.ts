class Counter {
  #count = 0;
  readonly step: number;
  constructor(step: number) {
    this.step = step;
  }
  tick(): number {
    this.#count += this.step;
    return this.#count;
  }
}
const counter = new Counter(3);
console.log(counter.tick(), counter.tick(), counter.tick());
function* naturals(): Generator<number> {
  for (let n = 1; ; n++) yield n;
}
const firstFive: number[] = [];
for (const n of naturals()) {
  if (firstFive.length === 5) break;
  firstFive.push(n);
}
console.log(firstFive.join(' '));
