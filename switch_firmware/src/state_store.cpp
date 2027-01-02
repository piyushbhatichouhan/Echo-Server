#include "state_store.h"
#include <EEPROM.h>

namespace {
constexpr uint32_t MAGIC = 0x45434831UL;  // "ECH1"
constexpr size_t EEPROM_SIZE = 64;

struct RawRecord {
  uint32_t magic;
  uint8_t autoRecovery;
  uint8_t manualOffHold;
  uint8_t checksum;
};

PersistedConfig current{true, false};

uint8_t computeChecksum(const RawRecord& rec) {
  return static_cast<uint8_t>((rec.magic & 0xFFU) ^ ((rec.magic >> 8) & 0xFFU) ^
                              (rec.autoRecovery * 31U) ^ (rec.manualOffHold * 17U) ^ 0xA5U);
}

void saveRecord() {
  RawRecord rec{
      MAGIC,
      static_cast<uint8_t>(current.autoRecovery ? 1 : 0),
      static_cast<uint8_t>(current.manualOffHold ? 1 : 0),
      0,
  };
  rec.checksum = computeChecksum(rec);
  EEPROM.put(0, rec);
  EEPROM.commit();
}
}  // namespace

void stateStoreInit() {
  EEPROM.begin(EEPROM_SIZE);
  RawRecord rec{};
  EEPROM.get(0, rec);

  if (rec.magic == MAGIC && rec.checksum == computeChecksum(rec)) {
    current.autoRecovery = (rec.autoRecovery != 0);
    current.manualOffHold = (rec.manualOffHold != 0);
  } else {
    current = PersistedConfig{true, false};
    saveRecord();
  }
}

PersistedConfig stateStoreGet() {
  return current;
}

void stateStoreSetAutoRecovery(bool enabled) {
  if (current.autoRecovery == enabled) {
    return;
  }
  current.autoRecovery = enabled;
  saveRecord();
}

void stateStoreSetManualOffHold(bool hold) {
  if (current.manualOffHold == hold) {
    return;
  }
  current.manualOffHold = hold;
  saveRecord();
}

