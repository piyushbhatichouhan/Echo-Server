#pragma once

#include <Arduino.h>
#include "power_sense.h"

enum class RemoteCommandType : uint8_t {
  NONE = 0,
  POWER_ON,
  GRACEFUL_OFF,
  FORCE_OFF,
  SET_AUTO_RECOVERY,
  CLEAR_LOCKOUT,
  REQUEST_STATUS
};

struct RemoteCommand {
  RemoteCommandType type;
  bool boolValue;
};

struct StatusSnapshot {
  PowerReading reading;
  const char* fsmState;
  bool autoRecovery;
  bool manualOffHold;
  uint8_t bootAttempts;
};

using CommandHandler = void (*)(const RemoteCommand& cmd);

void mqttBridgeInit(CommandHandler handler);
void mqttBridgeUpdate(bool allowBlockingReconnect, const StatusSnapshot& snapshot);
void mqttBridgePublishStatus(const StatusSnapshot& snapshot);
void mqttBridgePublishEvent(const char* eventName,
                            const StatusSnapshot& snapshot,
                            const char* details = nullptr);
bool mqttBridgeIsConnected();
bool mqttBridgeIsWifiConnected();

