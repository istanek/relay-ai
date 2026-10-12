import Link from "next/link";
import styles from "./notFound.module.css";

export default function NotFound() {
  return <main className={styles.page}>
    <section>
      <h1>This page is not part of Spark</h1>
      <p>Your saved chats are still available. Open generated files from their chat or Workspace.</p>
      <Link href="/">Return to chat</Link>
    </section>
  </main>;
}
