// What the black window says when the day looks wrong. Its own file: tools/night.mjs needs it before it opens the bank
export const strangeText = ({ day, lastClosed }) => `THE BANK IS NOT SURE WHICH DAY IT IS: this computer says ${day}, and the last day the bank closed is ${lastClosed}.
Until somebody looks, there is no interest, no instalment, no standing order and no daily check. If the clock is wrong, set it right and start the bank again.`;
