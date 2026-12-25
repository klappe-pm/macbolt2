import { fmt } from "@/components/bolt";

/** A moment, with how long ago it was while that still says more than the date. */
export function when(iso: string | null | undefined): string {
  const ago = fmt.ago(iso);
  return /ago$|^just now$/.test(ago) ? `${fmt.dateTime(iso)} (${ago})` : ago;
}
