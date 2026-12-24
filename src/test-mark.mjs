// The mark inside a test bank, saved in the file itself (PRAGMA application_id). fill-test-bank writes it,
// and only a bank that has it may be on the Wi-Fi: a label typed by hand (TEST_BANK=1) is not enough
export const TEST_BANK_MARK = 0x4c545354;
// While it is being filled. If the computer goes off then, there are people in it, but not all of them, and nobody can log in
export const FILLING_MARK = 0x4c545346;
