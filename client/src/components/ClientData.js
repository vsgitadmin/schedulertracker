"use client";
import { useClientPortal } from "../hooks/useClientPortal";
import { SkeletonBlock } from "./Skeleton";

/** Loads the signed-in client's data and hands it to `children(data)`; shows the spinner / error until then. */
export default function ClientData({ children }) {
  const { data, isLoading, error } = useClientPortal();
  if (isLoading) {
    return <SkeletonBlock />;
  }
  if (!data) {
    return (
      <div className="empty-state" style={{ marginTop: 48 }}>
        <i className="bi bi-exclamation-circle" />
        <div className="text-muted mt-2">{error?.message || "Couldn't load your data. Please refresh the page."}</div>
      </div>
    );
  }
  return children(data);
}
