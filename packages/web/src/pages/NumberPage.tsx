import { Navigate, useParams } from "react-router-dom";
import {
  destinationIdFromE164,
  resultsNumberPath,
} from "../api/client";

/**
 * Legacy `/numbers/:destinationId` redirects into the number-centric Results tab.
 */
export function NumberPage() {
  const { destinationId: rawId } = useParams();
  const destinationId =
    rawId?.startsWith("+")
      ? destinationIdFromE164(rawId)
      : rawId ?? "";

  if (!destinationId) {
    return <Navigate to="/results" replace />;
  }
  return <Navigate to={resultsNumberPath(destinationId)} replace />;
}
