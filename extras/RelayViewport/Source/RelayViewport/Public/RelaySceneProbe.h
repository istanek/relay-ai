#pragma once
#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "RelaySceneProbe.generated.h"

UCLASS()
class RELAYVIEWPORT_API URelaySceneProbe : public UBlueprintFunctionLibrary
{
    GENERATED_BODY()
public:
    UFUNCTION(BlueprintPure, Category="Relay")
    static FString ViewportState(UObject* Target);

    UFUNCTION(BlueprintCallable, Category="Relay")
    static bool SelectViewportMode(UObject* Target, bool bPathTracing);

    UFUNCTION(BlueprintCallable, Category="Relay")
    static bool DismissContentDrawer(UObject* Target);
};
