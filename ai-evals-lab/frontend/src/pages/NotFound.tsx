import { Link } from "react-router-dom";
import { EmptyState } from "../components/ui";

export default function NotFound() {
  return (
    <EmptyState
      icon="?"
      title="Page not found"
      body="The page you are looking for does not exist."
      action={
        <Link className="button primary" to="/">
          Back to overview
        </Link>
      }
    />
  );
}
