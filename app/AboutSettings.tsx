import { version } from "../package.json";
import styles from "./settingsExtras.module.css";

export default function AboutSettings() {
  return <section className={styles.about} aria-label="About RTX SPARK AI">
    <span className={styles.aboutMark} aria-hidden="true">✦</span>
    <h3 className={styles.aboutName}>RTX SPARK AI</h3>
    <p className={styles.aboutDescription}>Your personal agent workspace.</p>
    <dl className={styles.version}><dt>Software version</dt><dd>{version}</dd></dl>
    <p className={styles.credit}>@Igor Stanek™</p>
  </section>;
}
