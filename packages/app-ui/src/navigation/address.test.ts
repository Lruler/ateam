import { expect, it, vi } from "vitest";
import { connectAddress } from "./address";
import { NavigationStore } from "./store";

it("projects without a loop and treats external browser navigation as one intent", () => {
  const store = new NavigationStore("/chat/d/c");
  let address = "/chat/d/c";
  let listener: (() => void) | undefined;
  const replace = vi.fn((url: string) => {
    address = url;
  });
  let allowed = true;
  const off = connectAddress(
    store,
    {
      read: () => address,
      replace,
      subscribe: (fn) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
    },
    () => allowed,
  );
  store.go("/chat/d/c?settings=c");
  expect(address).toBe("/chat/d/c?settings=c");
  expect(replace).toHaveBeenCalledTimes(2);
  address = "/tasks?task=t";
  listener!();
  expect(store.getSnapshot().tab).toBe("tasks");
  expect(store.getSnapshot().location.search).toBe("?task=t");
  allowed = false;
  address = "/chat/private";
  listener!();
  expect(address).toBe("/tasks?task=t");
  off();
  store.dispose();
  store.go("/chat/private");
  expect(address).toBe("/tasks?task=t");
  expect(listener).toBeUndefined();
});

it.each(["?threads=1", "?files=1", "?files=1&threads=1"])(
  "opens the same conversation from an old list link %s",
  (search) => {
    const path = "/chat/w/workspace/c/channel";
    const store = new NavigationStore(path + search);
    expect(store.getSnapshot().location).toMatchObject({ pathname: path, search: "" });
  },
);

it("keeps the conversation and its other destinations when receiving an old list link", () => {
  const store = new NavigationStore("/chat");
  const path = "/activity/d/channel";
  const retained =
    "?thread=message&task=task&side=conversation&settings=channel&settingsPage=members&tag=one&tag=two";
  store.external(path + retained + "&files=1&threads=1");
  expect(store.getSnapshot().location).toMatchObject({ pathname: path, search: retained });
});

it("does not add a history entry for an old list link to the current view", () => {
  const path = "/chat/w/workspace/c/channel";
  const store = new NavigationStore("/chat");
  store.go(path + "?thread=message");
  const current = store.getSnapshot();

  store.external(path + "?thread=message&files=1");

  expect(store.getSnapshot()).toBe(current);
  store.back();
  expect(store.getSnapshot().location.pathname).toBe("/chat");
});
