const words = 'the quick brown fox jumps over the lazy dog'.split(' ');
const counts = new Map();
for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
console.log([...counts].map(([word, count]) => `${word}:${count}`).join(','));
console.log('Straße'.toUpperCase(), 'İ'.toLowerCase().length, 'á'.normalize('NFC').length);
