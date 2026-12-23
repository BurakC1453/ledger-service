// The mark inside a test bank, saved in the file itself (PRAGMA application_id). fill-test-bank writes it,
// and only a bank that has it may be on the Wi-Fi: a label typed by hand (TEST_BANK=1) is not enough
export const TEST_BANK_MARK = 0x4c545354;
