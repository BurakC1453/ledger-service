// Asks questions in the terminal and gives the typed answers back, in the same order.
// undefined = nobody answered (Ctrl+C, or no keyboard at all): whoever asks must treat that as a no.
// hidden: the typed letters are not shown on the screen, for passwords

import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export async function ask(questions, { hidden = false } = {}) {
  const screen = new Writable({
    write(text, encoding, done) {
      if (!hidden) process.stdout.write(text);
      done();
    },
  });
  const keyboard = createInterface({ input: process.stdin, output: screen, terminal: process.stdin.isTTY === true });
  const lines = keyboard[Symbol.asyncIterator]();
  const answers = [];
  for (const question of questions) {
    process.stdout.write(question);
    const { value } = await lines.next();
    // The Enter key was hidden too
    if (hidden || value === undefined) process.stdout.write('\n');
    answers.push(value);
  }
  keyboard.close();
  return answers;
}
