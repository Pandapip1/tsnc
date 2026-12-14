const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));
console.log(fib(20));
console.log([1, 2, 3].map((x) => x * x).reduce((a, b) => a + b, 0));
console.log(0.1 + 0.2, 2 ** 53, 7 % -3, -7 % 3, 1 / 3);
console.log(BigInt(2) ** 100n);
