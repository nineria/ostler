import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from "@ui-sdk/react/password-input";
import { post, type Locked } from "./api";
import { Brand } from "./Brand";
import { toast } from "./shared";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1) + ".";

/** Signs in, or sets the password: the first one, or a new one in place of the current one. */
function PasswordForm({
  kind,
  onDone,
}: {
  kind: "sign-in" | "first" | "change";
  onDone: () => void | Promise<void>;
}) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isNew = kind !== "sign-in";
  const label = { "sign-in": "Sign in", first: "Save password", change: "Change password" }[kind];
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = isNew
          ? await post("password", { current, password })
          : await post("login", { password });
        if (res.ok) return onDone();
        setBusy(false);
        setError(res.error ? sentence(res.error) : "That didn't work.");
      }}
    >
      {kind === "change" && (
        <Field>
          <FieldLabel>Current password</FieldLabel>
          <PasswordInput value={current} onValueChange={setCurrent} required>
            <PasswordInputControl autoFocus />
            <PasswordInputToggle aria-label="Show current password" />
          </PasswordInput>
        </Field>
      )}
      <Field>
        <FieldLabel>{isNew ? "New password" : "Password"}</FieldLabel>
        {/* A new password is shown while you type it, so a typo can't lock you out. */}
        <PasswordInput
          value={password}
          onValueChange={setPassword}
          required
          defaultVisible={isNew}
          autoComplete={isNew ? "new-password" : "current-password"}
        >
          <PasswordInputControl
            autoFocus={kind !== "change"}
            minLength={isNew ? 10 : undefined}
            aria-invalid={error && kind !== "change" ? true : undefined}
            aria-describedby={error ? "password-error" : undefined}
          />
          <PasswordInputToggle aria-label={isNew ? "Show new password" : "Show password"} />
        </PasswordInput>
        {isNew && (
          <FieldDescription>
            At least 10 characters. Three or four words work well.
          </FieldDescription>
        )}
      </Field>
      {error && (
        <p id="password-error" role="alert" className="m-0 font-medium text-bad">
          {error}
        </p>
      )}
      <Button type="submit" data-variant="solid" disabled={busy}>
        {busy ? "One moment…" : label}
      </Button>
    </form>
  );
}

/** Shown instead of the page until you sign in, or until a password exists. */
export function Login({ locked }: { locked: Locked }) {
  const client = useQueryClient();
  const reset = () => client.resetQueries();
  const setup = locked.login === "setup";
  return (
    <main className="mx-auto grid min-h-dvh max-w-96 content-center px-4 py-10">
      <div className="mb-8">
        <Brand />
      </div>
      <h1 className="title mt-0 mb-5 text-[30px]">
        {!setup ? "Sign in" : locked.here ? "Choose a password" : "Almost ready"}
      </h1>
      {!setup ? (
        <>
          <PasswordForm key="sign-in" kind="sign-in" onDone={reset} />
          <p className="mt-4 mb-0 text-[13px] text-label-2">
            This device stays signed in for 30 days.
          </p>
        </>
      ) : locked.here ? (
        <>
          <p className="mt-0 mb-5 text-label-2">
            You need it to open Ostler from your phone or another computer.
          </p>
          <PasswordForm key="first" kind="first" onDone={reset} />
        </>
      ) : (
        <>
          <p className="m-0 text-label-2">
            Ostler needs a password first. For safety, you choose it on the computer that runs
            Ostler.{" "}
            {locked.page ? "Open this address there:" : "Run this there, in Ostler's folder:"}
          </p>
          <p className="card mt-4 mb-4 p-4 text-center font-mono font-semibold">
            {locked.page || "./ostler password"}
          </p>
          <p className="m-0 text-label-2">Then come back here. This page continues by itself.</p>
        </>
      )}
    </main>
  );
}

/** Password and sign-out, in one menu. Without a password it offers to set one. */
export function Account({ hasPassword }: { hasPassword: boolean }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const signOut = async () => {
    const res = await post("logout");
    if (res.ok) location.reload();
    else toast("Couldn't sign out", { description: res.error });
  };
  return (
    <>
      <Menu onAction={(v) => (v === "out" ? void signOut() : setOpen(true))}>
        <MenuTrigger className="btn account">Account</MenuTrigger>
        <MenuContent>
          <MenuItem value="password">{hasPassword ? "Change password" : "Set a password"}</MenuItem>
          {hasPassword && <MenuItem value="out">Sign out</MenuItem>}
        </MenuContent>
      </Menu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogBackdrop />
        <DialogContent className="service-editor account-dialog">
          <div data-slot="stack">
            <DialogTitle>{hasPassword ? "Change password" : "Set a password"}</DialogTitle>
            <DialogDescription>
              {hasPassword
                ? "Your other devices have to sign in again."
                : "Every device has to sign in with it, this one too."}
            </DialogDescription>
          </div>
          <div className="my-4">
            <PasswordForm
              kind={hasPassword ? "change" : "first"}
              onDone={async () => {
                setOpen(false);
                toast(hasPassword ? "Password changed" : "Password set");
                await client.invalidateQueries();
              }}
            />
          </div>
          <DialogClose>Cancel</DialogClose>
        </DialogContent>
      </Dialog>
    </>
  );
}
