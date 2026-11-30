import { ReactNode, Suspense, lazy, useEffect } from "react";
import { ApiUser, type AdminExtensionViewLink } from "./api";
import { useAdminLocale } from "./admin-locale";
import { NativeExtensionAdminView } from "../components/platform/NativeExtensionAdminView";
import { usePublicationLocales } from "./usePublicationLocales";
import { RouteErrorBoundary } from "../components/common/RouteErrorBoundary";
import { PermissionDenied } from "../components/common/PermissionDenied";
import { RouteNotFound } from "../components/common/RouteNotFound";

// Lazy-loaded route chunks for optimized code splitting
const AnalyticsDashboard = lazy(() =>
  import("../components/layout/AnalyticsDashboard").then((m) => ({
    default: m.AnalyticsDashboard,
  })),
);
const PostsList = lazy(() =>
  import("../components/PostsList").then((m) => ({ default: m.PostsList })),
);
const PostEditor = lazy(() =>
  import("../components/PostEditor").then((m) => ({ default: m.PostEditor })),
);
const PagesList = lazy(() =>
  import("../components/PagesList").then((m) => ({ default: m.PagesList })),
);
const PageEditor = lazy(() =>
  import("../components/PageEditor").then((m) => ({ default: m.PageEditor })),
);
const TagsManager = lazy(() =>
  import("../components/TagsManager").then((m) => ({ default: m.TagsManager })),
);
const MediaLibrary = lazy(() =>
  import("../components/MediaLibrary").then((m) => ({
    default: m.MediaLibrary,
  })),
);
const MembersList = lazy(() =>
  import("../components/MembersList").then((m) => ({ default: m.MembersList })),
);
const PluginsPage = lazy(() =>
  import("../components/platform/PluginsPage").then((m) => ({
    default: m.PluginsPage,
  })),
);
const SettingsHub = lazy(() =>
  import("../components/settings/SettingsHub").then((m) => ({
    default: m.SettingsHub,
  })),
);
const ContentModelList = lazy(() =>
  import("../components/models/ContentModelList").then((m) => ({
    default: m.ContentModelList,
  })),
);
const ContentModelEditor = lazy(() =>
  import("../components/models/ContentModelEditor").then((m) => ({
    default: m.ContentModelEditor,
  })),
);
const VisualBuilderWorkspace = lazy(() =>
  import("../features/visual-builder/VisualBuilderWorkspace").then((m) => ({
    default: m.VisualBuilderWorkspace,
  })),
);
const DynamicCollectionList = lazy(() =>
  import("../components/collections/DynamicCollectionList").then((m) => ({
    default: m.DynamicCollectionList,
  })),
);
const DynamicCollectionEntryEditor = lazy(() =>
  import("../components/collections/DynamicCollectionEntryEditor").then((m) => ({
    default: m.DynamicCollectionEntryEditor,
  })),
);
const TranslationMatrix = lazy(() =>
  import("../components/translations/TranslationMatrix").then((m) => ({
    default: m.TranslationMatrix,
  })),
);
const TranslationEditor = lazy(() =>
  import("../components/translations/TranslationEditor").then((m) => ({
    default: m.TranslationEditor,
  })),
);
const TranslationReviewQueue = lazy(() =>
  import("../components/translations/TranslationReviewQueue").then((m) => ({
    default: m.TranslationReviewQueue,
  })),
);
const CommentsModeration = lazy(() =>
  import("../components/CommunitySettings").then((m) => ({
    default: m.CommunitySettings,
  })),
);

export interface RouteMatch {
  params: Record<string, string>;
  searchParams: URLSearchParams;
  pathname: string;
}

export interface AdminRouteDefinition {
  pattern: string;
  exact?: boolean;
  requiredPermission?: string;
  render: (ctx: {
    user: ApiUser;
    match: RouteMatch;
    onNavigate: (path: string) => void;
    can: (permissionKey: string) => boolean;
    extensionViews: readonly AdminExtensionViewLink[];
    extensionViewsLoading: boolean;
  }) => ReactNode;
}

/**
 * Route loading fallback skeleton
 */
const RouteLoadingFallback = () => (
  <div className="flex items-center justify-center min-h-[300px] w-full text-muted-foreground gap-2">
    <div className="h-5 w-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
    <span className="text-sm">Loading view...</span>
  </div>
);

/**
 * Parses route pattern like "/admin/posts/:postId" and matches against pathname.
 */
export function matchRoutePattern(
  pattern: string,
  pathname: string,
  exact = false,
): { matches: boolean; params: Record<string, string> } {
  const normPath = pathname.replace(/\/+$/, "") || "/";
  const normPattern = pattern.replace(/\/+$/, "") || "/";

  const patternParts = normPattern.split("/");
  const pathParts = normPath.split("/");

  if (exact && patternParts.length !== pathParts.length) {
    return { matches: false, params: {} };
  }

  if (!exact && pathParts.length < patternParts.length) {
    return { matches: false, params: {} };
  }

  const params: Record<string, string> = {};

  for (let i = 0; i < patternParts.length; i++) {
    const pPart = patternParts[i];
    const actualPart = pathParts[i];

    if (pPart === undefined || actualPart === undefined) {
      return { matches: false, params: {} };
    }

    if (pPart.startsWith(":")) {
      const paramName = pPart.slice(1);
      params[paramName] = actualPart;
    } else if (pPart !== actualPart) {
      return { matches: false, params: {} };
    }
  }

  return { matches: true, params };
}

/**
 * Declarative route map for Vibress Admin with granular route boundaries.
 */
function LegacyContentModelRedirect({
  to,
  onNavigate,
}: {
  to: string;
  onNavigate: (path: string) => void;
}) {
  useEffect(() => {
    onNavigate(to);
  }, [to, onNavigate]);
  return <RouteLoadingFallback />;
}

function PluginExtensionRoute({
  match, onNavigate, can, views, loading,
}: {
  match: RouteMatch;
  onNavigate: (path: string) => void;
  can: (permissionKey: string) => boolean;
  views: readonly AdminExtensionViewLink[];
  loading: boolean;
}) {
  const { tr } = useAdminLocale();
  if (loading) return <p role="status">{tr("Loading plugin view...")}</p>;
  const link = views.find((item) =>
    item.pluginId === match.params.pluginId &&
    item.viewId === match.params.viewId &&
    can(item.permission));
  return link
    ? <NativeExtensionAdminView link={link} />
    : <RouteNotFound path={match.pathname} onNavigate={onNavigate} />;
}

export const adminRoutes: AdminRouteDefinition[] = [
  // 1. Dashboard Root
  {
    pattern: "/admin",
    exact: true,
    render: ({ user, onNavigate, can }) => (
      <AnalyticsDashboard
        user={user}
        onNavigate={onNavigate}
        canReadAnalytics={can("analytics.read")}
        canReadPosts={can("posts.read")}
        canEditPosts={can("posts.edit")}
      />
    ),
  },
  // 2. Posts Routes
  {
    pattern: "/admin/posts",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate, can, match }) => (
      <PostsList
        key={match.pathname}
        onNavigate={onNavigate}
        canPublish={can("posts.publish")}
        canViewAnalytics={can("analytics.read")}
        canCreate={can("posts.create")}
        canEdit={can("posts.edit")}
        canDelete={can("posts.delete")}
      />
    ),
  },
  {
    pattern: "/admin/posts/drafts",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate, can, match }) => (
      <PostsList
        key={match.pathname}
        onNavigate={onNavigate}
        canPublish={can("posts.publish")}
        canViewAnalytics={can("analytics.read")}
        canCreate={can("posts.create")}
        canEdit={can("posts.edit")}
        canDelete={can("posts.delete")}
        filterStatus="draft"
      />
    ),
  },
  {
    pattern: "/admin/posts/review",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate, can, match }) => (
      <PostsList
        key={match.pathname}
        onNavigate={onNavigate}
        canPublish={can("posts.publish")}
        canViewAnalytics={can("analytics.read")}
        canCreate={can("posts.create")}
        canEdit={can("posts.edit")}
        canDelete={can("posts.delete")}
        filterStatus="in_review"
      />
    ),
  },
  {
    pattern: "/admin/posts/scheduled",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate, can, match }) => (
      <PostsList
        key={match.pathname}
        onNavigate={onNavigate}
        canPublish={can("posts.publish")}
        canViewAnalytics={can("analytics.read")}
        canCreate={can("posts.create")}
        canEdit={can("posts.edit")}
        canDelete={can("posts.delete")}
        filterStatus="scheduled"
      />
    ),
  },
  {
    pattern: "/admin/posts/published",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate, can, match }) => (
      <PostsList
        key={match.pathname}
        onNavigate={onNavigate}
        canPublish={can("posts.publish")}
        canViewAnalytics={can("analytics.read")}
        canCreate={can("posts.create")}
        canEdit={can("posts.edit")}
        canDelete={can("posts.delete")}
        filterStatus="published"
      />
    ),
  },
  {
    pattern: "/admin/posts/new",
    exact: true,
    requiredPermission: "posts.create",
    render: ({ user, onNavigate, can }) => (
      <PostEditor
        currentUserId={user.id}
        canPublish={can("posts.publish")}
        onNavigate={onNavigate}
      />
    ),
  },
  {
    pattern: "/admin/posts/:postId",
    exact: true,
    requiredPermission: "posts.edit",
    render: ({ user, match, onNavigate, can }) => (
      <PostEditor
        postId={match.params.postId}
        currentUserId={user.id}
        canPublish={can("posts.publish")}
        onNavigate={onNavigate}
      />
    ),
  },
  // 3. Pages Routes
  {
    pattern: "/admin/pages",
    exact: true,
    requiredPermission: "pages.read",
    render: ({ onNavigate, can, match }) => (
      <PagesList
        key={match.pathname}
        onNavigate={onNavigate}
        canPublish={can("pages.publish")}
        canViewAnalytics={can("analytics.read")}
        canCreate={can("pages.create")}
        canEdit={can("pages.edit")}
        canDelete={can("pages.delete")}
      />
    ),
  },
  {
    pattern: "/admin/pages/new",
    exact: true,
    requiredPermission: "pages.create",
    render: ({ user, onNavigate, can }) => (
      <PageEditor
        currentUserId={user.id}
        canPublish={can("pages.publish")}
        onNavigate={onNavigate}
      />
    ),
  },
  {
    pattern: "/admin/pages/:pageId",
    exact: true,
    requiredPermission: "pages.edit",
    render: ({ user, match, onNavigate, can }) => (
      <PageEditor
        pageId={match.params.pageId}
        currentUserId={user.id}
        canPublish={can("pages.publish")}
        onNavigate={onNavigate}
      />
    ),
  },
  // 4. Translations & Multilingual Editorial Management
  {
    pattern: "/admin/translations",
    exact: true,
    requiredPermission: "translations.read",
    render: ({ onNavigate }) => <TranslationMatrix onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/translations/queue",
    exact: true,
    requiredPermission: "translations.review",
    render: ({ onNavigate, can }) => (
      <TranslationReviewQueue
        onNavigate={onNavigate}
        canPublish={can("translations.publish")}
      />
    ),
  },
  {
    pattern: "/admin/translations/:translationId",
    exact: true,
    requiredPermission: "translations.edit",
    render: ({ match, onNavigate, can }) => (
      <TranslationEditor
        translationId={match.params.translationId}
        onNavigate={onNavigate}
        canPublish={can("translations.publish")}
      />
    ),
  },
  {
    pattern: "/admin/content/:contentType/:contentId/translate/:targetLocale",
    exact: true,
    requiredPermission: "translations.create",
    render: ({ match, onNavigate, can }) => (
      <TranslationEditor
        contentType={match.params.contentType as any}
        contentId={match.params.contentId}
        targetLocale={match.params.targetLocale}
        onNavigate={onNavigate}
        canPublish={can("translations.publish")}
      />
    ),
  },
  // Schema administration belongs under Settings → Advanced.
  // Register canonical routes before the broad /admin/settings/:section fallback.
  {
    pattern: "/admin/settings/advanced/content-models",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate, can }) => (
      <ContentModelList onNavigate={onNavigate} canManage={can("settings.edit")} />
    ),
  },
  {
    pattern: "/admin/settings/advanced/content-models/new",
    exact: true,
    requiredPermission: "settings.edit",
    render: ({ onNavigate }) => <ContentModelEditor onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/advanced/content-models/:modelId",
    exact: true,
    requiredPermission: "settings.edit",
    render: ({ match, onNavigate }) => (
      <ContentModelEditor modelId={match.params.modelId} onNavigate={onNavigate} />
    ),
  },
  {
    pattern: "/admin/visual-builder",
    exact: true,
    requiredPermission: "settings.edit",
    render: () => <VisualBuilderWorkspace />,
  },
  // Preserve the intermediate Settings → Site links and historic bookmarks.
  {
    pattern: "/admin/settings/content-models",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate }) => <LegacyContentModelRedirect to="/admin/settings/advanced/content-models" onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/content-models/new",
    exact: true,
    requiredPermission: "settings.edit",
    render: ({ onNavigate }) => <LegacyContentModelRedirect to="/admin/settings/advanced/content-models/new" onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/content-models/:modelId",
    exact: true,
    requiredPermission: "settings.edit",
    render: ({ match, onNavigate }) => (
      <LegacyContentModelRedirect
        to={`/admin/settings/advanced/content-models/${encodeURIComponent(match.params.modelId || "")}`}
        onNavigate={onNavigate}
      />
    ),
  },
  // Preserve old admin bookmarks; redirect into Settings rather than render a second view.
  {
    pattern: "/admin/models",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ onNavigate }) => <LegacyContentModelRedirect to="/admin/settings/advanced/content-models" onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/models/new",
    exact: true,
    requiredPermission: "settings.edit",
    render: ({ onNavigate }) => <LegacyContentModelRedirect to="/admin/settings/advanced/content-models/new" onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/models/:modelId",
    exact: true,
    requiredPermission: "settings.edit",
    render: ({ match, onNavigate }) => (
      <LegacyContentModelRedirect to={`/admin/settings/advanced/content-models/${encodeURIComponent(match.params.modelId || "")}`} onNavigate={onNavigate} />
    ),
  },
  // Entries remain editorial content, not publication configuration.
  {
    pattern: "/admin/collections/:modelSlug",
    exact: true,
    requiredPermission: "posts.read",
    render: ({ match, onNavigate, can }) => (
      <DynamicCollectionList modelSlug={match.params.modelSlug || ""} onNavigate={onNavigate} canEdit={can("posts.edit")} />
    ),
  },
  {
    pattern: "/admin/collections/:modelSlug/new",
    exact: true,
    requiredPermission: "posts.edit",
    render: ({ match, onNavigate, can }) => (
      <DynamicCollectionEntryEditor modelSlug={match.params.modelSlug || ""} onNavigate={onNavigate} canPublish={can("posts.publish")} />
    ),
  },
  {
    pattern: "/admin/collections/:modelSlug/:entryId",
    exact: true,
    requiredPermission: "posts.edit",
    render: ({ match, onNavigate, can }) => (
      <DynamicCollectionEntryEditor
        modelSlug={match.params.modelSlug || ""}
        entryId={match.params.entryId}
        onNavigate={onNavigate}
        canPublish={can("posts.publish")}
      />
    ),
  },
  // Content & Taxonomies
  {
    pattern: "/admin/tags",
    exact: true,
    requiredPermission: "tags.read",
    render: ({ can }) => (
      <TagsManager
        canCreate={can("tags.create")}
        canEdit={can("tags.edit")}
        canDelete={can("tags.delete")}
      />
    ),
  },
  {
    pattern: "/admin/media",
    exact: false,
    requiredPermission: "media.read",
    render: ({ can }) => (
      <MediaLibrary
        canUpload={can("media.upload")}
        canEdit={can("media.edit")}
        canDelete={can("media.delete")}
      />
    ),
  },
  {
    pattern: "/admin/members",
    exact: false,
    requiredPermission: "members.read",
    render: ({ can }) => <MembersList canManage={can("members.manage")} />,
  },
  // Dedicated Plugins management page (publication permission checked by router).
  {
    pattern: "/admin/plugins",
    exact: true,
    requiredPermission: "plugins.read",
    render: ({ onNavigate, extensionViews }) => (
      <PluginsPage onNavigate={onNavigate} extensionViews={extensionViews} />
    ),
  },
  // 5. Settings Hub Routes & Backward-Compatible Aliases
  {
    pattern: "/admin/settings",
    exact: true,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="general" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/general",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="general" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/site",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="site" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/themes",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="site" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/storage",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="site" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/membership",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="membership" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/billing",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="membership" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/subscriptions",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="membership" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/growth",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="growth" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/newsletters",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="growth" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/analytics",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="growth" can={can} onNavigate={onNavigate} />,
  },
  // 7. Comments & Community Moderation Queue
  {
    pattern: "/admin/comments",
    exact: true,
    requiredPermission: "comments.read",
    render: ({ can }) => <CommentsModeration canModerate={can("comments.moderate")} />,
  },
  {
    pattern: "/admin/community",
    exact: true,
    requiredPermission: "comments.read",
    render: ({ can }) => <CommentsModeration canModerate={can("comments.moderate")} />,
  },
  {
    pattern: "/admin/settings/advanced",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="advanced" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/platform",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="advanced" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/operations",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="advanced" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/localization",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="general" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/language",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="general" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/locales",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="general" can={can} onNavigate={onNavigate} />,
  },
  {
    pattern: "/admin/settings/i18n",
    exact: false,
    render: ({ can, onNavigate }) => <SettingsHub initialSection="general" can={can} onNavigate={onNavigate} />,
  },
  // Host-owned extension views; never accept plugin-controlled React routes.
  {
    pattern: "/admin/extensions/:pluginId/:viewId",
    exact: true,
    render: ({ match, onNavigate, can, extensionViews, extensionViewsLoading }) => (
      <PluginExtensionRoute
        match={match}
        onNavigate={onNavigate}
        can={can}
        views={extensionViews}
        loading={extensionViewsLoading}
      />
    ),
  },
  {
    pattern: "/admin/settings/:section",
    exact: false,
    render: ({ match, can, onNavigate }) => (
      <SettingsHub
        initialSection={
          ["general", "site", "membership", "growth", "advanced"].includes(
            match.params.section || "",
          )
            ? match.params.section
            : "general"
        }
        can={can}
        onNavigate={onNavigate}
      />
    ),
  },
];

function TranslationFeatureBoundary({
  pathname,
  onNavigate,
  children,
}: {
  pathname: string;
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  const { data, isLoading } = usePublicationLocales();
  if (isLoading) return <RouteLoadingFallback />;
  if (!data?.isMultilingual) {
    return <RouteNotFound path={pathname} onNavigate={onNavigate} />;
  }
  return <>{children}</>;
}

/**
 * Resolves current path to matching route with guards, suspense, and error boundaries.
 */
export function renderAdminRoute(options: {
  pathname: string;
  user: ApiUser;
  onNavigate: (path: string) => void;
  can: (permissionKey: string) => boolean;
  extensionViews?: readonly AdminExtensionViewLink[];
  extensionViewsLoading?: boolean;
}): ReactNode {
  const { pathname, user, onNavigate, can, extensionViews = [], extensionViewsLoading = false } = options;

  let currentPathname = pathname;
  let searchParams = new URLSearchParams();

  try {
    const url = new URL(pathname, "http://localhost");
    currentPathname = url.pathname;
    searchParams = url.searchParams;
  } catch {
    // pathname is clean
  }

  for (const route of adminRoutes) {
    const { matches, params } = matchRoutePattern(
      route.pattern,
      currentPathname,
      route.exact ?? false,
    );

    if (matches) {
      if (route.requiredPermission && !can(route.requiredPermission)) {
        return (
          <RouteErrorBoundary>
            <PermissionDenied
              requiredPermission={route.requiredPermission}
              onNavigate={onNavigate}
            />
          </RouteErrorBoundary>
        );
      }

      const isTranslationPath =
        currentPathname.startsWith("/admin/translations") ||
        (currentPathname.startsWith("/admin/content/") &&
          currentPathname.includes("/translate/"));
      const view = route.render({
        user,
        match: { pathname: currentPathname, params, searchParams },
        onNavigate,
        can,
        extensionViews,
        extensionViewsLoading,
      });
      return (
        <RouteErrorBoundary>
          <Suspense fallback={<RouteLoadingFallback />}>
            {isTranslationPath
              ? <TranslationFeatureBoundary pathname={currentPathname} onNavigate={onNavigate}>{view}</TranslationFeatureBoundary>
              : view}
          </Suspense>
        </RouteErrorBoundary>
      );
    }
  }

  // 404 Fallback
  return (
    <RouteErrorBoundary>
      <RouteNotFound path={currentPathname} onNavigate={onNavigate} />
    </RouteErrorBoundary>
  );
}
