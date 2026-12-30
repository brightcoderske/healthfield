import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

type State<T> = { path: string | null; data: T | null; error: ApiError | null };

/**
 * Loads one address and keeps up with it as it changes. Only the latest request may answer, so
 * fast typing or leaving a screen can never show old results. Pass null to wait.
 */
export function useApi<T>(path: string | null, token?: string | null) {
  const [state, setState] = useState<State<T>>({ path: null, data: null, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    if (!path) return;
    try {
      const data = await api<T>(path, { token });
      if (request === latest.current) setState({ path, data, error: null });
    } catch (caught) {
      const error = caught instanceof ApiError ? caught : new ApiError(0, "Something went wrong. Please try again.");
      // A failed refresh keeps what is already on screen.
      if (request === latest.current) setState((old) => ({ path, data: old.path === path ? old.data : null, error }));
    }
  }, [path, token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set once the request answers
    void load();
    const counter = latest;
    return () => { counter.current++; };
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const mine = state.path === path;
  return { data: mine ? state.data : null, error: mine ? state.error : null, loading: Boolean(path) && !mine, refreshing, refresh };
}
