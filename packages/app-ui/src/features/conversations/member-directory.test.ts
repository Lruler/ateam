import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { MemberDirectory, type DirectoryMember } from "./member-directory";

vi.mock("@/router", () => ({ useNav: () => ({}) }));
vi.mock("@/features/direct-pairs/hooks", () => ({ useDirectPairs: () => [] }));
vi.mock("@/features/session/hooks", () => ({
  useViewerUser: () => ({ data: { id: "self" } }),
  isRegistrationRequired: () => false,
  isBackendUnreachable: () => false,
  isUpdateRequired: () => false,
}));

it("withholds member names and controls when a previously successful roster is forbidden", async () => {
  const queryClient = new QueryClient();
  const key = ["scoped-directory-test"];
  const members: DirectoryMember[] = [
    {
      kind: "human",
      id: "other",
      name: "private-handle",
      displayName: "Previously visible member",
      avatarUrl: null,
    },
  ];
  const render = () => {
    const query = queryClient.getQueryState<DirectoryMember[]>(key);
    return renderToStaticMarkup(
      createElement(MemberDirectory, {
        context: "Previously visible project",
        members: query?.data ?? [],
        status: query?.status === "success" ? "ready" : "error",
      }),
    );
  };

  await queryClient.fetchQuery({ queryKey: key, queryFn: async () => members });
  expect(render()).toContain("Previously visible member");
  const forbidden = new ApiError(403, "Forbidden", "");
  await expect(
    queryClient.fetchQuery({
      queryKey: key,
      queryFn: async () => {
        throw forbidden;
      },
    }),
  ).rejects.toBe(forbidden);
  expect(queryClient.getQueryData(key)).toEqual(members);

  const unavailable = render();
  expect(unavailable).toContain('role="alert"');
  expect(unavailable).not.toContain("Previously visible project");
  expect(unavailable).not.toContain("Previously visible member");
  expect(unavailable).not.toContain("data-member-kind");
  queryClient.clear();
});
