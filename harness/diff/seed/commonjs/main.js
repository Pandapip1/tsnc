const path = require('node:path');
console.log(path.basename('/a/b/c.txt'), typeof module, typeof exports, this === module.exports);
