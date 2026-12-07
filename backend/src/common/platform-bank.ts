/**
 * Where a school pays Future Realm by transfer. The account is set on the server (PLATFORM_BANK_NAME, PLATFORM_BANK_ACCOUNT_NAME,
 * PLATFORM_BANK_ACCOUNT_NUMBER); until all three are there, a school is told so rather than asked to pay into nothing.
 */
export function payByTransfer(reference: string): string {
  const [bank, name, number] = [process.env.PLATFORM_BANK_NAME, process.env.PLATFORM_BANK_ACCOUNT_NAME, process.env.PLATFORM_BANK_ACCOUNT_NUMBER].map((value) => value?.trim());
  return bank && name && number
    ? `Pay by bank transfer to ${bank}, ${name}, account ${number}, quoting ${reference}.`
    : `Future Realm's bank account is not shown here yet. Ask Future Realm for it before transferring, and quote ${reference}.`;
}
