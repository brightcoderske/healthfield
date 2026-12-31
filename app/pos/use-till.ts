"use client";

import { useSyncExternalStore } from "react";
import { subscribeTill, tillState, tillStateOnServer } from "./till-connection";

/** The connection and the sales kept on this computer, always up to date in every part of the till. */
export const useTill = () => useSyncExternalStore(subscribeTill, tillState, tillStateOnServer);
