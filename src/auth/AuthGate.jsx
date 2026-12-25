import React, { useEffect, useState } from "react";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { STORE_ROOT } from "../config/store";

export default function AuthGate({ children }) {
  const [user, setUser] = useState(null);
  const [member, setMember] = useState(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => onAuthStateChanged(auth, async (nextUser) => {
    setUser(nextUser);
    setMember(null);
    if (nextUser) {
      try {
        const ref = doc(db, ...STORE_ROOT, "members", nextUser.uid);
        const snap = await getDoc(ref);
        if (snap.exists() && snap.data().active === true) setMember(snap.data());
      } catch {
        setError("Could not load staff access. Check Firestore setup.");
      }
    }
    setLoading(false);
  }), []);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      setError(err.code === "auth/invalid-credential"
        ? "Email or password is incorrect."
        : err.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="auth-screen"><div className="auth-card">Checking secure access…</div></div>;

  if (!user) return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-mark">B</div>
        <div className="auth-eyebrow">BURGR LABB · POS + ERP</div>
        <h1>Welcome back</h1>
        <p>Sign in with your staff account.</p>
        <label htmlFor="staff-email">Email address</label>
        <input id="staff-email" type="email" autoComplete="username"
          required value={email} onChange={e => setEmail(e.target.value)} />
        <label htmlFor="staff-password">Password</label>
        <input id="staff-password" type="password" autoComplete="current-password"
          required value={password} onChange={e => setPassword(e.target.value)} />
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <small>Public registration is disabled. Ask the owner for an account.</small>
      </form>
    </div>
  );

  if (!member) return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-mark">B</div>
        <h1>Account pending</h1>
        <p>This login has not yet been assigned an active staff profile.</p>
        <p>{user.email}</p>
        {error && <div className="auth-error">{error}</div>}
        <button onClick={() => signOut(auth)}>Sign out</button>
      </div>
    </div>
  );

  return <>
    {children}
    <div className="auth-session">
      <span>{user.email} · {member.role || "Staff"}</span>
      <button onClick={() => signOut(auth)}>Sign out</button>
    </div>
  </>;
}
