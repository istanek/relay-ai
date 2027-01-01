#include "RelayWalkCharacter.h"
#include "RelaySceneProbe.h"
#include "Camera/CameraComponent.h"
#include "Components/CapsuleComponent.h"
#include "Components/InputComponent.h"
#include "Engine/World.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "GameFramework/PlayerController.h"
#include "HAL/IConsoleManager.h"
#include "InputKeyEventArgs.h"

ARelayWalkGameMode::ARelayWalkGameMode()
{
    DefaultPawnClass = ARelayWalkCharacter::StaticClass();
}

ARelayWalkCharacter::ARelayWalkCharacter()
{
    PrimaryActorTick.bCanEverTick = true;
    GetCapsuleComponent()->InitCapsuleSize(30.f, 88.f);
    GetCharacterMovement()->MaxWalkSpeed = 180.f;
    GetCharacterMovement()->MaxStepHeight = 24.f;
    bUseControllerRotationYaw = true;
    UCameraComponent* Eye = CreateDefaultSubobject<UCameraComponent>(TEXT("WalkCamera"));
    Eye->SetupAttachment(GetCapsuleComponent());
    Eye->SetRelativeLocation(FVector(0, 0, 72));
    Eye->bUsePawnControlRotation = true;
    Eye->FieldOfView = 85.f;
}

void ARelayWalkCharacter::SetupPlayerInputComponent(UInputComponent* Input)
{
    Super::SetupPlayerInputComponent(Input);
    Input->BindAxisKey(EKeys::MouseX, this, &ARelayWalkCharacter::LookRight);
    Input->BindAxisKey(EKeys::MouseY, this, &ARelayWalkCharacter::LookUp);
    Input->BindKey(EKeys::P, IE_Pressed, this, &ARelayWalkCharacter::TogglePathTracing);
}

void ARelayWalkCharacter::Tick(float DeltaSeconds)
{
    Super::Tick(DeltaSeconds);
    APlayerController* PC = Cast<APlayerController>(GetController());
    if (!PC || !PC->IsLocalController() || PC->IsMoveInputIgnored() || !InputEnabled()) return;
    const float Forward = float(PC->IsInputKeyDown(EKeys::W)) - float(PC->IsInputKeyDown(EKeys::S));
    const float Right = float(PC->IsInputKeyDown(EKeys::D)) - float(PC->IsInputKeyDown(EKeys::A));
    AddMovementInput((Forward * GetActorForwardVector() + Right * GetActorRightVector()).GetClampedToMaxSize(1.f));
}

void ARelayWalkCharacter::LookRight(float Value) { AddControllerYawInput(Value); }
void ARelayWalkCharacter::LookUp(float Value) { AddControllerPitchInput(-Value); }

void ARelayWalkCharacter::TogglePathTracing()
{
    const FString Mode = URelaySceneProbe::ViewportState(this);
    if (Mode == TEXT("pathtracing"))
    {
        URelaySceneProbe::SelectViewportMode(this, false);
        return;
    }
    const IConsoleVariable* Enabled = IConsoleManager::Get().FindConsoleVariable(TEXT("r.PathTracing"));
    if (Mode == TEXT("lit") && Enabled && Enabled->GetInt() == 1)
        URelaySceneProbe::SelectViewportMode(this, true);
}

bool ARelayWalkCharacter::TestWalkInput(bool bToggle, bool bPressed)
{
#if WITH_EDITOR
    APlayerController* PC = Cast<APlayerController>(GetController());
    if (PC && PC->IsLocalController() && GetWorld() && GetWorld()->WorldType == EWorldType::PIE)
    {
        PC->InputKey(FInputKeyEventArgs::CreateSimulated(bToggle ? EKeys::P : EKeys::W,
            bPressed ? IE_Pressed : IE_Released, bPressed ? 1.f : 0.f));
        return true;
    }
#endif
    return false;
}
