import CaseWorkspace from "@/components/CaseWorkspace";

/**
 * The active product is the authenticated canonical case workflow. The older
 * forensic replay prototype remains in the repository for compatibility, but is
 * deliberately not rendered with synthetic findings or hard-coded mission IDs.
 */
export default function Home() {
  return <CaseWorkspace />;
}
