const delay = (ms, value) => new Promise((done) => setTimeout(() => done(value), ms));
const results = await Promise.all([delay(5, 'a'), delay(1, 'b'), delay(3, 'c')]);
console.log(results.join(''));
try {
  await Promise.reject(new RangeError('boom'));
} catch (error) {
  console.log(error instanceof RangeError, error.message);
}
process.stdout.write('done\n');
