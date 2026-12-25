import { Suspense, lazy, type ReactNode } from "react";
import { Navigate, Outlet, createBrowserRouter, useLocation } from "react-router";

import { RequestError, SIGN_IN_PATH, useJobs, useLiveUpdates, useMe, useQueue, useSignOut } from "@client/lib/api";
import { ButtonLink } from "@client/ui/button";
import { ContextMenuProvider } from "@client/ui/context-menu";
import { EmptyState } from "@client/ui/scene/empty-state";
import { AppShell, Page } from "@client/ui/shell";
import { canSlice } from "@shared/roles";

function Root() {
  useLiveUpdates();
  return (
    // Right-click menus on every page, sign-in and the kit included.
    <ContextMenuProvider>
      <Suspense fallback={<Waiting />}>
        <Outlet />
      </Suspense>
    </ContextMenuProvider>
  );
}

function Waiting() {
  return (
    <div className="ground grid min-h-dvh place-items-center">
      <EmptyState art="loading" title="Opening Pretty Print" />
    </div>
  );
}

/** Everything behind sign-in: the sidebar shell around the page. */
function SignedIn() {
  const me = useMe();
  const queue = useQueue();
  // Admins see how many prints wait for review: the same number as the In review tab.
  const review = useJobs({ scope: "all", status: "in_review" }, { enabled: me.data?.role === "admin" });
  const signOut = useSignOut();
  const where = useLocation();

  if (me.error instanceof RequestError && me.error.status === 401) {
    const next = where.pathname + where.search;
    return <Navigate to={`${SIGN_IN_PATH}${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`} replace />;
  }
  if (me.error) {
    return (
      <div className="ground grid min-h-dvh place-items-center p-6">
        <EmptyState art="error" title="Pretty Print is not answering">
          Give it a moment, then reload the page.
        </EmptyState>
      </div>
    );
  }
  if (!me.data) return <Waiting />;

  const inQueue = queue.data?.stats.inQueue ?? null;
  return (
    <AppShell
      me={me.data}
      counts={{ queue: inQueue, review: review.data?.counts.in_review ?? null }}
      onLogout={() => signOut.mutate()}
    >
      <Suspense
        fallback={
          <div className="grid min-h-[60dvh] place-items-center">
            <EmptyState art="loading" title="Loading" />
          </div>
        }
      >
        <Outlet />
      </Suspense>
    </AppShell>
  );
}

/** The Slicer and the plate screens, for makers and admins; members get "not here", like the API. */
function SlicerOnly({ children }: { children?: ReactNode }) {
  const { data: me } = useMe();
  if (!me) return null;
  return canSlice(me.role) ? (children ?? <Outlet />) : <Lost />;
}

/** Admin pages answer "not here" to members, like the API does. */
function AdminOnly({ children }: { children?: ReactNode }) {
  const { data: me } = useMe();
  if (!me) return null;
  return me.role === "admin" ? (children ?? <Outlet />) : <Lost />;
}

function Lost() {
  return (
    <Page title="Not here">
      <div className="px px-card p-10">
        <EmptyState
          art="no-results"
          title="There is nothing here"
          action={
            <ButtonLink to="/" kind="main" icon="nozzle">
              Go to Print
            </ButtonLink>
          }
        >
          The page may have moved, or it is only for admins.
        </EmptyState>
      </div>
    </Page>
  );
}

const SignIn = lazy(() => import("@client/pages/sign-in"));
const Print = lazy(() => import("@client/pages/print"));
const Queue = lazy(() => import("@client/pages/queue"));
const AllPrints = lazy(() => import("@client/pages/all-prints"));
const Plates = lazy(() => import("@client/pages/plates"));
const PlatePage = lazy(() => import("@client/pages/plate"));
const PlateBuilder = lazy(() => import("@client/pages/plate-builder"));
const Sliced = lazy(() => import("@client/pages/sliced"));
const Printers = lazy(() => import("@client/pages/printers"));
const PrinterPage = lazy(() => import("@client/pages/printer"));
const History = lazy(() => import("@client/pages/history"));
const Settings = lazy(() => import("@client/pages/settings"));
const Kit = lazy(() => import("@client/pages/kit"));
const Slicer = lazy(() => import("@client/pages/slicer"));

export const router = createBrowserRouter([
  {
    element: <Root />,
    children: [
      { path: SIGN_IN_PATH, element: <SignIn /> },
      {
        element: <SignedIn />,
        children: [
          { path: "/", element: <Print /> },
          { path: "/queue", element: <Queue /> },
          { path: "/kit", element: <Kit /> },
          {
            // A maker reaches only their own plates here; the server says 404 to the rest.
            element: <SlicerOnly />,
            children: [
              { path: "/slicer", element: <Slicer /> },
              { path: "/plates/new", element: <PlateBuilder /> },
              { path: "/plates/sliced", element: <Sliced /> },
              { path: "/plates/:code", element: <PlatePage /> },
              { path: "/plates/:code/edit", element: <PlateBuilder /> },
            ],
          },
          {
            element: <AdminOnly />,
            children: [
              { path: "/prints", element: <AllPrints /> },
              { path: "/plates", element: <Plates /> },
              { path: "/printers", element: <Printers /> },
              { path: "/printers/:code", element: <PrinterPage /> },
              { path: "/printers/settings", element: <Settings /> },
              { path: "/history", element: <History /> },
              // The wrap is a box over History now; old links still find it.
              { path: "/wrapped", element: <Navigate to="/history?wrapped=1" replace /> },
            ],
          },
          { path: "*", element: <Lost /> },
        ],
      },
    ],
  },
]);
