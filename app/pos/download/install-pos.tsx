"use client";

import { CheckCircle2, Download } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { installPos, useInstallOffer, useJustInstalled, useOwnWindow } from "../installed";
import styles from "../pos.module.css";

/** Where "Download POS" on the website leads: installs Healthfield POS on this computer. */
export function InstallPos() {
  const offered = useInstallOffer();
  const installed = useJustInstalled();
  const ownWindow = useOwnWindow();
  const [byHand, setByHand] = useState(false);
  async function install() { if (!(await installPos())) setByHand(true); }
  return <main className={styles.openPage}><section className={styles.openCard}>
    <Image src="/icons/pos-192.png" alt="" width={84} height={84} unoptimized/>
    <span className={styles.eyebrow}>For the shop&apos;s computers</span>
    <h1>{installed ? "Healthfield POS is installed" : "Healthfield POS"}</h1>
    {installed || ownWindow ? <>
      <p>Open it from its icon on the desktop or in the Start menu. Sign in there once with internet and open your cashier session; after that it also opens and sells without internet.</p>
      {ownWindow ? <div className={styles.sessionDecision}><button type="button" onClick={() => window.location.assign("/pos")}><CheckCircle2/> Open the till</button></div> : null}
    </> : <>
      <p>The till as an app of its own, with its own icon and window. It sells with or without internet, sends the sales by itself when the network is back, and keeps itself up to date.</p>
      <div className={styles.installSteps}>
        <button type="button" className={styles.confirmPay} onClick={() => void install()}><Download/> Install on this computer</button>
        {byHand && !offered ? <div className={styles.unverified} role="status">
          <b>Install it from the browser&apos;s own menu:</b>
          <ul>
            <li><b>Chrome:</b> the three dots at the top right, then “Cast, save and share”, then “Install page as app”.</li>
            <li><b>Edge:</b> the three dots at the top right, then “Apps”, then “Install this site as an app”.</li>
            <li>Another browser: open this page in Chrome or Edge first.</li>
          </ul>
          If the menu says “Open in Healthfield POS”, it is installed already.
        </div> : null}
        <small>Install it once on each computer that is used as a till. It works in Chrome and Edge.</small>
      </div>
    </>}
  </section></main>;
}
