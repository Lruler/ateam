import { useQuery, useQueryClient, queryOptions } from "@tanstack/react-query";
import {
  apiPaths,
  RuntimeModelsResponseSchema,
  runtimeCatalogEntry,
  type RuntimeKind,
} from "@ateam/shared";
import { api } from "@/lib/api";

export const runtimeModelsKey = (hostId: string, runtime: RuntimeKind) =>
  ["host-runtime-models", hostId, runtime] as const;

export const supportsRuntimeModels = (runtime: RuntimeKind): boolean =>
  RuntimeModelsResponseSchema.shape.runtime.safeParse(runtime).success;

/** Each query retains its addressed host even if the user selects another
 * computer before the response arrives. Both create and edit use this contract. */
export function runtimeModelsQueryOptions(hostId: string, runtime: RuntimeKind, force = false) {
  return queryOptions({
    queryKey: runtimeModelsKey(hostId, runtime),
    staleTime: 30_000,
    retry: false,
    queryFn: async () => {
      const path = apiPaths.hostRuntimeModels(hostId, runtime);
      const result = RuntimeModelsResponseSchema.parse(
        await api<unknown>(force ? `${path}&force=1` : path),
      );
      if (result.runtime !== runtime) throw new Error("Model catalog runtime mismatch");
      return result;
    },
  });
}

export function useRuntimeModels(
  hostId: string | null | undefined,
  runtime: RuntimeKind,
  options: { enabled?: boolean } = {},
) {
  const client = useQueryClient();
  const dynamic = supportsRuntimeModels(runtime);
  const enabled = Boolean(hostId) && dynamic && (options.enabled ?? true);
  const query = useQuery({ ...runtimeModelsQueryOptions(hostId ?? "", runtime), enabled });

  async function refresh(): Promise<void> {
    if (!enabled || !hostId) return;
    try {
      await client.fetchQuery({
        ...runtimeModelsQueryOptions(hostId, runtime, true),
        staleTime: 0,
      });
    } catch {
      // Keep previous suggestions and expose the error. Discovery failure must
      // never block a manually entered model or the runtime's default.
    }
  }

  return {
    suggestions: dynamic
      ? (query.data?.models ?? runtimeCatalogEntry(runtime).modelSuggestions)
      : runtimeCatalogEntry(runtime).modelSuggestions,
    modelNames: query.data?.model_names,
    effortsFor(model: string | null) {
      const id = model ?? query.data?.default_model;
      return id &&
        query.data?.reasoning_by_model &&
        Object.hasOwn(query.data.reasoning_by_model, id)
        ? query.data.reasoning_by_model[id]?.supported_efforts
        : undefined;
    },
    enabled,
    isFetching: enabled && query.isFetching,
    isError: enabled && query.isError,
    hasLoaded: query.data !== undefined,
    refresh,
  };
}
