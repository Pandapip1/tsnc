const counter = (start: number) => {
  let count = start;
  return () => {
    count = count + 1;
    return count;
  };
};
const next = counter(10);
console.log(next());
console.log(next());
