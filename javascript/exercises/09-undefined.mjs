// Exercise 9: undefined (guide section 9)
//
// 1. Print book.title and read the error. Why does it happen?
// 2. Fix it with an if: print the title when the book was found,
//    and print not found when it wasn't.
//
// Should print:
//   not found
//
// Then change 'Ulysses' to 'Dune' and check that it prints Dune.
// Set it back to 'Ulysses' for the checker.

const books = [{ title: 'Dune' }, { title: 'Emma' }];
const book = books.find((b) => b.title === 'Ulysses');

