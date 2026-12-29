"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useAuth } from "../lib/AuthContext";

/** The signed-in client's projects, RFIs and change orders (GET /client-portal).
 * Keyed by user: the query cache outlives a logout, and one client must never see another's. */
export function useClientPortal() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["client-portal", user?.username],
    queryFn: () => api.get("/client-portal"),
    enabled: user?.role === "client",
  });
}

/** Saves answers to an RFI's questions as drafts (not sent yet): `responses` = [{ question_id, answer }]. */
export function useSaveRfiDrafts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, responses }) => api.put(`/client-portal/rfis/${id}/drafts`, { responses }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["client-portal"] }),
  });
}

/** "Mark complete & proceed": sends every draft answer on the RFI to Vectorshades — or, with
  * `questionIds`, only those questions' drafts ("Mark complete" on one question). */
export function useCompleteRfi() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, questionIds }) => api.post(`/client-portal/rfis/${id}/complete`, questionIds ? { question_ids: questionIds } : {}),
    onSettled: () => qc.invalidateQueries({ queryKey: ["client-portal"] }),
  });
}

/** Submits answers to an RFI's questions: `responses` = [{ question_id, answer }]. */
export function useRespondToRfi() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, responses }) => api.post(`/client-portal/rfis/${id}/responses`, { responses }),
    // Also after a refusal (already answered by Vectorshades) — the page is then out of date.
    onSettled: () => qc.invalidateQueries({ queryKey: ["client-portal"] }),
  });
}
