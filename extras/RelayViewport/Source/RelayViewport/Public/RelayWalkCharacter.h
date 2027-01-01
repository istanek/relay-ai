#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "GameFramework/GameModeBase.h"
#include "RelayWalkCharacter.generated.h"

/** Opt in through the walkthrough map's GameMode override. No global input mappings. */
UCLASS()
class RELAYVIEWPORT_API ARelayWalkCharacter : public ACharacter
{
    GENERATED_BODY()
public:
    ARelayWalkCharacter();
    virtual void Tick(float DeltaSeconds) override;
    virtual void SetupPlayerInputComponent(UInputComponent* Input) override;

    /** Feed only W or P to this local test pawn's controller in PIE. Never sends desktop input. */
    UFUNCTION(BlueprintCallable, Category="Relay")
    bool TestWalkInput(bool bToggle, bool bPressed);

private:
    void LookRight(float Value);
    void LookUp(float Value);
    void TogglePathTracing();
};

UCLASS()
class RELAYVIEWPORT_API ARelayWalkGameMode : public AGameModeBase
{
    GENERATED_BODY()
public:
    ARelayWalkGameMode();
};
