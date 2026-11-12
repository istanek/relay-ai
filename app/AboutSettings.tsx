"use client";
import { useState } from "react";
import { version } from "../package.json";
import { FEATURE_GUIDE, RELEASE_NOTES } from "@/lib/client/featureGuide";
import { renderMarkdown } from "@/lib/client/markdownRender";
import styles from "./settingsExtras.module.css";

/**
 * The guide is bundled as source (scripts/bundle-feature-guide.mjs), not read from docs/: that folder
 * is development material the release audit keeps out of the installer, so the people the guide is
 * written for were the only ones who could not read it.
 */
export default function AboutSettings() {
  const [guideOpen, setGuideOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  return <section className={styles.about} aria-label="About Relay AI">
    <span className={styles.aboutMark} aria-hidden="true">✦</span>
    <h3 className={styles.aboutName}>Relay AI</h3>
    <p className={styles.aboutDescription}>Your personal agent workspace.</p>
    <dl className={styles.version}><dt>Software version</dt><dd>{version}</dd></dl>
    <details className={styles.guide} open={guideOpen} onToggle={event => setGuideOpen(event.currentTarget.open)}>
      <summary>What this app can do</summary>
      {guideOpen && <div className={styles.guideBody}>{renderMarkdown(FEATURE_GUIDE, {})}</div>}
    </details>
    {/* After an update the app said nothing about what had changed, and this is the one place that knows the version. */}
    {RELEASE_NOTES && <details className={styles.guide} open={notesOpen} onToggle={event => setNotesOpen(event.currentTarget.open)}>
      <summary>What is new in {version}</summary>
      {notesOpen && <div className={styles.guideBody}>{renderMarkdown(RELEASE_NOTES, {})}</div>}
    </details>}
    <p className={styles.credit}>@Igor Stanek™</p>
  </section>;
}
