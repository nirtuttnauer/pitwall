import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** What went wrong, as a sentence: an error's message, or whatever was thrown. */
export const errorText = (e: unknown) => String((e as { message?: unknown } | null)?.message ?? e);
