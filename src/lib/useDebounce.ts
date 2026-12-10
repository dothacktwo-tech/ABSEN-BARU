import { useEffect, useState } from 'react';

export function useDebounce<T>(value: T, delayMs = 450): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

// Debounces search text (450ms default) and suppresses DB queries for 1-2 character fragments
// so Supabase egress stays low while typing.
export function useSearchDebounce(value: string, delayMs = 450, minChars = 3): string {
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    const trimmed = value.trim();
    const timer = window.setTimeout(() => {
      if (trimmed.length === 0) {
        setDebounced('');
      } else if (trimmed.length >= minChars) {
        setDebounced(trimmed);
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs, minChars]);

  return debounced;
}
