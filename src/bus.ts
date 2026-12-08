export type BusEvent = { event: string; data: string };
type Listener = (e: BusEvent) => void;

const topics = new Map<string, Set<Listener>>();

/** In-process pub/sub feeding the SSE endpoints. Topics look like `job:3` or `batch:7`. */
export const bus = {
  publish(topic: string, event: string, data: string) {
    for (const fn of topics.get(topic) ?? []) fn({ event, data });
  },
  subscribe(topic: string, fn: Listener): () => void {
    let set = topics.get(topic);
    if (!set) topics.set(topic, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) topics.delete(topic);
    };
  },
};
