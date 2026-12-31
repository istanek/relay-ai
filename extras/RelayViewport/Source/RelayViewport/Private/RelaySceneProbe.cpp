#include "RelaySceneProbe.h"
#include "Engine/GameViewportClient.h"
#include "Engine/World.h"
#include "Modules/ModuleManager.h"
#include "RenderUtils.h"
#if WITH_EDITOR
#include "Editor.h"
#include "StatusBarSubsystem.h"
#endif

IMPLEMENT_MODULE(FDefaultModuleImpl, RelayViewport)

static UGameViewportClient* RelayGameViewport(UObject* Target)
{
    UWorld* World = IsValid(Target) ? Target->GetWorld() : nullptr;
    return World && World->WorldType == EWorldType::PIE ? World->GetGameViewport() : nullptr;
}

FString URelaySceneProbe::ViewportState(UObject* Target)
{
    UGameViewportClient* Viewport = RelayGameViewport(Target);
    if (!Viewport || !IsRayTracingEnabled()) return TEXT("unknown");
    const bool bPath = Viewport->EngineShowFlags.PathTracing;
    if (Viewport->ViewModeIndex == VMI_PathTracing && bPath) return TEXT("pathtracing");
    if (Viewport->ViewModeIndex == VMI_Lit && !bPath) return TEXT("lit");
    return TEXT("unknown");
}

bool URelaySceneProbe::SelectViewportMode(UObject* Target, bool bPathTracing)
{
    UGameViewportClient* Viewport = RelayGameViewport(Target);
    if (!Viewport || !IsRayTracingEnabled()) return false;
    Viewport->SetViewMode(bPathTracing ? VMI_PathTracing : VMI_Lit);
    return true;
}

bool URelaySceneProbe::DismissContentDrawer(UObject* Target)
{
#if WITH_EDITOR
    if (!GEditor || !RelayGameViewport(Target)) return false;
    UStatusBarSubsystem* Status = GEditor->GetEditorSubsystem<UStatusBarSubsystem>();
    return Status && Status->DismissContentBrowserDrawer();
#else
    return false;
#endif
}
