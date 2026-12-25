import type { BridgeClient } from "./bridge-client";

export async function waitForSelector(
  client: BridgeClient,
  selector: string,
  timeoutMs = 3_000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const serialized = JSON.stringify(selector);
  while (Date.now() < deadline) {
    const remaining = Math.max(250, deadline - Date.now());
    const found = await client
      .evalJs<boolean>(`Boolean(document.querySelector(${serialized}))`, remaining)
      .catch(() => false);
    if (found) return true;
    await Bun.sleep(40);
  }
  return false;
}

export async function waitForGone(
  client: BridgeClient,
  selector: string,
  timeoutMs = 3_000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const serialized = JSON.stringify(selector);
  while (Date.now() < deadline) {
    const remaining = Math.max(250, deadline - Date.now());
    const found = await client.evalJs<boolean>(
      `Boolean(document.querySelector(${serialized}))`,
      remaining
    );
    if (!found) return true;
    await Bun.sleep(40);
  }
  return false;
}

export async function clickSelector(client: BridgeClient, selector: string): Promise<boolean> {
  const serialized = JSON.stringify(selector);
  return client.evalJs<boolean>(`(() => {
    const el = document.querySelector(${serialized});
    if (!el) return false;
    el.click();
    return true;
  })()`);
}

export async function clickRekaTab(client: BridgeClient, selector: string): Promise<boolean> {
  const serialized = JSON.stringify(selector);
  return client.evalJs<boolean>(`(() => {
    const el = document.querySelector(${serialized});
    if (!el) return false;
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    el.click();
    return true;
  })()`);
}

export async function fillInput(
  client: BridgeClient,
  selector: string,
  value: string
): Promise<boolean> {
  const serializedSel = JSON.stringify(selector);
  const serializedVal = JSON.stringify(value);
  return client.evalJs<boolean>(`(() => {
    const el = document.querySelector(${serializedSel});
    if (!el) return false;
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, ${serializedVal});
    else el.value = ${serializedVal};
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
}

export async function pressKey(client: BridgeClient, key: string): Promise<void> {
  const serialized = JSON.stringify(key);
  await client.evalJs(`(() => {
    const target = document.activeElement?.isConnected ? document.activeElement : window;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: ${serialized}, bubbles: true }));
  })()`);
}

export async function openSettingsDialog(client: BridgeClient): Promise<boolean> {
  const alreadyOpen = await client
    .evalJs<boolean>(`Boolean(document.querySelector('[data-testid="settings-dialog"]'))`)
    .catch(() => false);
  if (alreadyOpen) return true;
  const clicked = await clickSelector(client, '[data-testid="settings-btn"]');
  if (!clicked) return false;
  return waitForSelector(client, '[data-testid="settings-dialog"]', 2_000);
}

export async function closeSettingsDialog(client: BridgeClient): Promise<void> {
  const isOpen = await client
    .evalJs<boolean>(`Boolean(document.querySelector('[data-testid="settings-dialog"]'))`)
    .catch(() => false);
  if (!isOpen) return;

  await clickSelector(client, '[data-testid="settings-dialog"] [data-slot="dialog-close"]').catch(
    () => {}
  );
  const closed = await waitForGone(client, '[data-testid="settings-dialog"]', 1_500);
  if (!closed) {
    throw new Error("SettingsDialog remained open after clicking close");
  }
}
