package server

import (
	"bytes"
	"compress/gzip"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed all:static
var embeddedFrontendFiles embed.FS

var frontendFiles = func() fs.FS {
	subtree, err := fs.Sub(embeddedFrontendFiles, "static")
	if err != nil {
		panic(err)
	}

	return subtree
}()

type App struct {
	mcp           *MCPService
	config        Config
	db            *sql.DB
	auth          *AuthService
	conversations *ConversationService
	runtime       *AgentRuntime
	providers     *ProviderService
	webTools      *WebToolSettingsService
	capability    CapabilitySet
}

func NewApp(config Config) (*App, error) {
	config.AppEnv = strings.ToLower(strings.TrimSpace(config.AppEnv))
	if config.AppEnv == "" {
		config.AppEnv = "development"
	}
	if err := validateConfig(config); err != nil {
		return nil, err
	}
	if err := prepareDatabaseFiles(config.DBPath); err != nil {
		return nil, err
	}

	db, err := sql.Open("sqlite", config.DBPath)
	if err != nil {
		return nil, fmt.Errorf("open db: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	if _, err := db.Exec(`PRAGMA foreign_keys = ON;`); err != nil {
		db.Close()
		return nil, fmt.Errorf("enable foreign keys: %w", err)
	}
	if _, err := db.Exec(`PRAGMA journal_mode = WAL;`); err != nil {
		db.Close()
		return nil, fmt.Errorf("enable wal mode: %w", err)
	}
	if _, err := db.Exec(`PRAGMA synchronous = NORMAL;`); err != nil {
		db.Close()
		return nil, fmt.Errorf("set sqlite synchronous mode: %w", err)
	}
	if _, err := db.Exec(`PRAGMA busy_timeout = 5000;`); err != nil {
		db.Close()
		return nil, fmt.Errorf("set busy timeout: %w", err)
	}

	if err := applyMigrations(db); err != nil {
		db.Close()
		return nil, err
	}

	auth := NewAuthService(db, config)
	if err := auth.BootstrapAdmin(); err != nil {
		db.Close()
		return nil, err
	}
	conversations := NewConversationService(db)
	assets, err := newAssetService(config, db)
	if err != nil {
		db.Close()
		return nil, err
	}
	conversations.assets = assets
	providers := NewProviderService(db, config)
	conversations.providers = providers
	webTools := NewWebToolSettingsService(db, config)
	mcp := NewMCPService(db, config)
	mcp.conversations = conversations
	runtime := NewAgentRuntime(db, conversations, providers, webTools)
	runtime.mcp = mcp
	runtime.SetGenUIEnabled(config.GenUIEnabled)
	runtime.genUIPromptMode = config.GenUIPromptMode
	runtime.genUIRepair, err = newGenUIRepairer(config.GenUIRepairValidator)
	if err != nil {
		db.Close()
		return nil, err
	}
	if config.ChatSkillsEnabled {
		runtime.chatSkills = builtinChatSkills
	}

	app := &App{
		mcp:           mcp,
		config:        config,
		db:            db,
		auth:          auth,
		conversations: conversations,
		runtime:       runtime,
		providers:     providers,
		webTools:      webTools,
		capability: CapabilitySet{
			Auth: AuthCapabilities{
				Enabled:       config.AuthEnabled,
				SignupEnabled: config.AuthEnabled && config.AllowSignup,
			},
			Providers: ProviderCapabilities{
				SystemProvidersEnabled:   config.SystemProviderEnabled,
				UserProvidersEnabled:     config.UserProvidersEnabled,
				CanDisableSystemProvider: config.AllowUserDisableSystem && config.SystemProviderAllowDisable,
				CanAddCustomBaseURL:      config.AllowUserCustomProviderURL,
				CanSyncModels:            config.AllowUserModelSync || config.SystemProviderModelSync,
			},
			Models: ModelCapabilities{
				CanSelectModel:     true,
				DefaultModelLocked: config.LockChatModel,
			},
			GenUI: GenUICapabilities{
				Enabled: config.GenUIEnabled,
			},
		},
	}

	assets.startCleanup(&conversations.commandMu)
	runtime.StartWorkers()
	return app, nil
}

func (app *App) Stop() { app.runtime.Close(); app.conversations.assets.closeCleanup(); app.mcp.Close() }

func (app *App) Close() error {
	app.runtime.Close()
	app.conversations.assets.closeCleanup()
	app.mcp.Close()
	return app.db.Close()
}

func (app *App) Handler() http.Handler {
	mux := http.NewServeMux()
	for _, route := range []string{
		"GET /api/mcp/servers", "POST /api/mcp/servers", "GET /api/mcp/servers/{id}", "PATCH /api/mcp/servers/{id}", "DELETE /api/mcp/servers/{id}",
		"GET /api/mcp/servers/{id}/{action}", "POST /api/mcp/servers/{id}/{action}", "PATCH /api/mcp/servers/{id}/tools/{toolId}",
		"GET /api/mcp/approvals", "POST /api/mcp/approvals/{approvalId}",
	} {
		mux.HandleFunc(route, app.handleMCP)
	}

	mux.HandleFunc("GET /api/assets/{assetId}", app.handleGetAsset)
	mux.HandleFunc("GET /api/health", app.handleHealth)
	mux.HandleFunc("GET /api/app/capabilities", app.handleCapabilities)
	mux.HandleFunc("POST /api/auth/signup", app.handleSignup)
	mux.HandleFunc("POST /api/auth/login", app.handleLogin)
	mux.HandleFunc("POST /api/auth/token", app.handleTokenLogin)
	mux.HandleFunc("POST /api/auth/logout", app.handleLogout)
	mux.HandleFunc("GET /api/me", app.handleMe)
	mux.HandleFunc("GET /api/me/sessions/events", app.handleSessionListEvents)
	mux.HandleFunc("PATCH /api/me/email", app.handleChangeEmail)
	mux.HandleFunc("PATCH /api/me/password", app.handleChangePassword)
	mux.HandleFunc("GET /api/me/preferences", app.handleGetPreferences)
	mux.HandleFunc("PATCH /api/me/preferences", app.handleUpdatePreferences)
	mux.HandleFunc("GET /api/me/chat-settings", app.handleGetChatSettingsPreferences)
	mux.HandleFunc("PATCH /api/me/chat-settings", app.handleUpdateChatSettingsPreferences)
	mux.HandleFunc("GET /api/me/web-tools", app.handleGetWebToolSettings)
	mux.HandleFunc("PATCH /api/me/web-tools", app.handleUpdateWebToolSettings)
	mux.HandleFunc("GET /api/providers", app.handleListProviders)
	mux.HandleFunc("POST /api/providers", app.handleCreateProvider)
	mux.HandleFunc("PATCH /api/providers/{providerId}", app.handleUpdateProvider)
	mux.HandleFunc("DELETE /api/providers/{providerId}", app.handleDeleteProvider)
	mux.HandleFunc("GET /api/models", app.handleListModels)
	mux.HandleFunc("POST /api/models", app.handleCreateCustomModel)
	mux.HandleFunc("DELETE /api/models", app.handleDeleteCustomModel)
	mux.HandleFunc("POST /api/models/sync", app.handleSyncModels)
	mux.HandleFunc("PATCH /api/models/metadata", app.handleUpdateModelMetadata)
	mux.HandleFunc("GET /api/sessions", app.handleListSessions)
	mux.HandleFunc("GET /api/sessions/search", app.handleSearchSessions)
	mux.HandleFunc("GET /api/sessions/{friendlyId}", app.handleGetSession)
	mux.HandleFunc("POST /api/sessions", app.handleCreateSession)
	mux.HandleFunc("GET /api/imports", app.handleConversationImportSettings)
	mux.HandleFunc("POST /api/imports/{source}", app.handleConversationImport)
	mux.HandleFunc("PATCH /api/sessions/{friendlyId}/settings", app.handleUpdateConversationSettings)
	mux.HandleFunc("PATCH /api/sessions/{friendlyId}", app.handleRenameSession)
	mux.HandleFunc("PATCH /api/sessions/{friendlyId}/pin", app.handlePinSession)
	mux.HandleFunc("DELETE /api/sessions/{friendlyId}", app.handleDeleteSession)
	mux.HandleFunc("GET /api/sessions/{friendlyId}/history", app.handleSessionHistory)
	mux.HandleFunc("POST /api/sessions/{friendlyId}/messages", app.handleSendMessage)
	mux.HandleFunc("POST /api/ephemeral/messages", app.handleEphemeralMessage)
	mux.HandleFunc("POST /api/sessions/{friendlyId}/clone", app.handleCloneSession)
	mux.HandleFunc("POST /api/sessions/{friendlyId}/messages/{messageId}/edit", app.handleEditUserMessage)
	mux.HandleFunc("DELETE /api/sessions/{friendlyId}/messages/{messageId}", app.handleDeleteUserMessage)
	mux.HandleFunc("POST /api/sessions/{friendlyId}/runs/{runId}/retry", app.handleRetryRun)
	mux.HandleFunc("POST /api/sessions/{friendlyId}/stop", app.handleStopSessionRuns)
	mux.HandleFunc("GET /api/sessions/{friendlyId}/events", app.handleSessionEvents)
	mux.Handle("/", app.frontendHandler())

	return withRequestBodyTimeout(app.withCommonMiddleware(app.withBrowserSecurity(mux)))
}

func (app *App) frontendHandler() http.Handler {
	staticFiles := http.FileServer(http.FS(frontendFiles))

	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet && request.Method != http.MethodHead {
			http.NotFound(writer, request)
			return
		}

		if target, ok := app.frontendRedirectTarget(request); ok {
			http.Redirect(writer, request, target, http.StatusFound)
			return
		}

		assetPath := strings.TrimPrefix(path.Clean(request.URL.Path), "/")
		if assetPath == "." || assetPath == "" {
			serveFrontendIndex(writer, request)
			return
		}

		if frontendAssetExists(assetPath) {
			staticFiles.ServeHTTP(writer, request)
			return
		}

		if strings.HasPrefix(assetPath, "assets/") {
			writer.Header().Set("Cache-Control", noStorePolicy)
			http.NotFound(writer, request)
			return
		}

		serveFrontendIndex(writer, request)
	})
}

func (app *App) frontendRedirectTarget(request *http.Request) (string, bool) {
	if !app.config.AuthEnabled {
		return "", false
	}

	if strings.HasPrefix(request.URL.Path, "/api/") {
		return "", false
	}
	if !isProtectedFrontendRoute(request.URL.Path) && !isGuestOnlyFrontendRoute(request.URL.Path) {
		return "", false
	}

	user, err := app.auth.CurrentUser(request.Context(), app.sessionTokenFromRequest(request))
	isAuthenticated := err == nil && user != nil

	switch {
	case isAuthenticated && isGuestOnlyFrontendRoute(request.URL.Path):
		return "/new", true
	case !isAuthenticated && isProtectedFrontendRoute(request.URL.Path):
		return "/auth", true
	default:
		return "", false
	}
}

func isProtectedFrontendRoute(pathname string) bool {
	return pathname == "/new" ||
		pathname == "/settings" ||
		strings.HasPrefix(pathname, "/chat/")
}

func isGuestOnlyFrontendRoute(pathname string) bool {
	return pathname == "/auth" || pathname == "/signup"
}

func frontendAssetExists(name string) bool {
	file, err := frontendFiles.Open(name)
	if err != nil {
		return false
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		return false
	}

	return !info.IsDir()
}

func serveFrontendIndex(writer http.ResponseWriter, request *http.Request) {
	indexContent, err := fs.ReadFile(frontendFiles, "index.html")
	if err != nil {
		http.Error(
			writer,
			"frontend assets are not available; run `pnpm build` first",
			http.StatusServiceUnavailable,
		)
		return
	}
	http.ServeContent(
		writer,
		request,
		"index.html",
		time.Time{},
		bytes.NewReader(indexContent),
	)
}

func (app *App) withCommonMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("Cache-Control", cacheControlPolicy(request))
		writer.Header().Set("X-Content-Type-Options", "nosniff")

		if strings.HasPrefix(request.URL.Path, "/api/") {
			writer.Header().Set("Content-Type", "application/json; charset=utf-8")
		}

		if canCompressResponse(request) {
			addVaryHeader(writer.Header(), "Accept-Encoding")
		}
		if !shouldCompressResponse(request) {
			next.ServeHTTP(writer, request)
			return
		}

		writer.Header().Set("Content-Encoding", "gzip")
		writer.Header().Del("Content-Length")
		gzipWriter := gzip.NewWriter(writer)
		defer gzipWriter.Close()
		next.ServeHTTP(&gzipResponseWriter{
			ResponseWriter: writer,
			writer:         gzipWriter,
		}, request)
	})
}
