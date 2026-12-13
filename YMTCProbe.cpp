// YMTCProbe - passive, read-only observer for the YMTC PC41Q NVMe controller (PCI 1E49:1081).
//
// What it does: logs PCI config space, PCIe link/ASPM/AER state and the NVMe controller
// registers (CAP, VS, CC, CSTS) once at attach and then keeps sampling, logging only changes.
// What it does NOT do: it never writes to the device, never enables bus mastering, never opens
// the provider and never claims the disk. It uses its own IOMatchCategory, so Apple's NVMe
// driver attaches exactly as before and this kext just watches.
//
// Read the output in Recovery with:   dmesg | grep YMTCProbe

#include <IOKit/IOLib.h>
#include <IOKit/IOService.h>
#include <IOKit/IOWorkLoop.h>
#include <IOKit/IOTimerEventSource.h>
#include <IOKit/pci/IOPCIDevice.h>

#define super IOService

class YMTCProbe : public IOService {
    OSDeclareDefaultStructors(YMTCProbe)

    IOPCIDevice        *pci;
    IOMemoryMap        *bar;
    volatile uint8_t   *regs;
    IOWorkLoop         *wl;
    IOTimerEventSource *timer;
    uint8_t             pcieCap;
    uint16_t            aerCap;
    uint32_t            tick;
    bool                haveLast;
    uint16_t            lastCmd, lastLnkSta, lastDevSta;
    uint32_t            lastCC, lastCSTS, lastUE, lastCE;

    uint8_t  findCap(uint8_t id);
    uint16_t findExtCap(uint16_t id);
    uint32_t rd32(uint32_t off) { return *(volatile uint32_t *)(regs + off); }
    void     dumpStatic();
    void     sample();
    void     onTimer(IOTimerEventSource *src);
    void     releaseAll();

public:
    bool init(OSDictionary *dict) override;
    bool start(IOService *provider) override;
    void stop(IOService *provider) override;
    void free() override;
};

OSDefineMetaClassAndStructors(YMTCProbe, IOService)

static inline uint32_t uptimeMs() {
    uint64_t abs = 0, ns = 0;
    clock_get_uptime(&abs);
    absolutetime_to_nanoseconds(abs, &ns);
    return (uint32_t)(ns / 1000000ULL);
}

bool YMTCProbe::init(OSDictionary *dict) {
    if (!super::init(dict)) return false;
    pci = nullptr; bar = nullptr; regs = nullptr; wl = nullptr; timer = nullptr;
    pcieCap = 0; aerCap = 0; tick = 0; haveLast = false;
    lastCmd = lastLnkSta = lastDevSta = 0;
    lastCC = lastCSTS = lastUE = lastCE = 0;
    return true;
}

uint8_t YMTCProbe::findCap(uint8_t id) {
    if (!(pci->configRead16(0x06) & 0x10)) return 0;          // no capability list
    uint8_t p = pci->configRead8(0x34) & 0xFC;
    for (int i = 0; p && i < 48; i++) {
        if (pci->configRead8(p) == id) return p;
        p = pci->configRead8(p + 1) & 0xFC;
    }
    return 0;
}

uint16_t YMTCProbe::findExtCap(uint16_t id) {
    uint16_t off = 0x100;
    for (int i = 0; off && i < 48; i++) {
        uint32_t hdr = pci->configRead32(off);
        if (hdr == 0 || hdr == 0xFFFFFFFF) return 0;
        if ((hdr & 0xFFFF) == id) return off;
        off = (hdr >> 20) & 0xFFC;
    }
    return 0;
}

void YMTCProbe::dumpStatic() {
    uint16_t ven = pci->configRead16(0x00), dev = pci->configRead16(0x02);
    uint32_t cls = pci->configRead32(0x08);
    uint16_t cmd = pci->configRead16(0x04), sts = pci->configRead16(0x06);
    IOLog("YMTCProbe: PCI %04x:%04x rev=%02x class=%06x cmd=%04x (MSE=%u BME=%u) status=%04x subsys=%04x:%04x\n",
          ven, dev, cls & 0xFF, cls >> 8, cmd, (cmd >> 1) & 1, (cmd >> 2) & 1, sts,
          pci->configRead16(0x2C), pci->configRead16(0x2E));

    uint8_t pm = findCap(0x01);
    if (pm) IOLog("YMTCProbe: PM cap @%02x PMCSR power state D%u\n", pm, pci->configRead16(pm + 4) & 3);

    uint8_t msix = findCap(0x11), msi = findCap(0x05);
    if (msix) {
        uint16_t mc = pci->configRead16(msix + 2);
        IOLog("YMTCProbe: MSI-X present: enabled=%u funcmask=%u tablesize=%u\n", (mc >> 15) & 1, (mc >> 14) & 1, (mc & 0x7FF) + 1);
    }
    if (msi) {
        uint16_t mc = pci->configRead16(msi + 2);
        IOLog("YMTCProbe: MSI present: enabled=%u multiMsgCapable=%u\n", mc & 1, (mc >> 1) & 7);
    }

    pcieCap = findCap(0x10);
    if (pcieCap) {
        uint32_t lcap = pci->configRead32(pcieCap + 0x0C);
        uint16_t lctl = pci->configRead16(pcieCap + 0x10), lsta = pci->configRead16(pcieCap + 0x12);
        IOLog("YMTCProbe: PCIe link: cap maxGen=%u maxWidth=x%u aspmSupport=%u | ctl aspmEnabled=%u | sta gen=%u width=x%u\n",
              lcap & 0xF, (lcap >> 4) & 0x3F, (lcap >> 10) & 3, lctl & 3, lsta & 0xF, (lsta >> 4) & 0x3F);
    }
    aerCap = findExtCap(0x0001);
    uint16_t l1ss = findExtCap(0x001E);
    IOLog("YMTCProbe: AER ext cap %s, L1 PM Substates ext cap %s\n", aerCap ? "present" : "absent", l1ss ? "present" : "absent");
    if (l1ss) IOLog("YMTCProbe: L1SS ctl1=%08x\n", pci->configRead32(l1ss + 0x08));

    bar = pci->mapDeviceMemoryWithRegister(0x10, kIOMapInhibitCache);   // BAR0
    if (bar) {
        regs = (volatile uint8_t *)(uintptr_t)bar->getVirtualAddress();
        IOLog("YMTCProbe: BAR0 mapped, length=0x%x\n", (unsigned)bar->getLength());
    } else {
        IOLog("YMTCProbe: could not map BAR0\n");
    }

    if (regs && (cmd & 0x2) && ven != 0xFFFF) {
        uint32_t lo = rd32(0x00), hi = rd32(0x04), vs = rd32(0x08);
        if (lo == 0xFFFFFFFF && hi == 0xFFFFFFFF) {
            IOLog("YMTCProbe: CAP reads all-ones (device not responding on MMIO)\n");
        } else {
            IOLog("YMTCProbe: CAP lo=%08x hi=%08x MQES=%u CQR=%u AMS=%u TO=%ums DSTRD=%u NSSRS=%u CSS=%02x BPS=%u MPSMIN=%uB MPSMAX=%uB\n",
                  lo, hi, (lo & 0xFFFF) + 1, (lo >> 16) & 1, (lo >> 17) & 3, ((lo >> 24) & 0xFF) * 500,
                  hi & 0xF, (hi >> 4) & 1, (hi >> 5) & 0xFF, (hi >> 13) & 1,
                  4096u << ((hi >> 16) & 0xF), 4096u << ((hi >> 20) & 0xF));
            IOLog("YMTCProbe: NVMe VS=%u.%u.%u\n", vs >> 16, (vs >> 8) & 0xFF, vs & 0xFF);
        }
    } else {
        IOLog("YMTCProbe: skipping MMIO (MSE off or config space unreadable)\n");
    }
}

void YMTCProbe::sample() {
    uint16_t ven = pci->configRead16(0x00);
    if (ven == 0xFFFF) {
        IOLog("YMTCProbe[%u @%ums]: config space reads 0xFFFF -> device gone / link down\n", tick, uptimeMs());
        return;
    }
    uint16_t cmd = pci->configRead16(0x04);
    uint16_t lsta = pcieCap ? pci->configRead16(pcieCap + 0x12) : 0;
    uint16_t dsta = pcieCap ? pci->configRead16(pcieCap + 0x0A) : 0;
    uint32_t ue = aerCap ? pci->configRead32(aerCap + 0x04) : 0;
    uint32_t ce = aerCap ? pci->configRead32(aerCap + 0x10) : 0;
    uint32_t cc = 0, csts = 0;
    bool mmio = regs && (cmd & 0x2);
    if (mmio) { cc = rd32(0x14); csts = rd32(0x1C); }

    bool changed = !haveLast || cmd != lastCmd || lsta != lastLnkSta || dsta != lastDevSta ||
                   cc != lastCC || csts != lastCSTS || ue != lastUE || ce != lastCE;
    if (changed || (tick % 30) == 0) {
        IOLog("YMTCProbe[%u @%ums]%s cmd=%04x lnkSta=%04x(gen%u x%u) devSta=%04x aerUE=%08x aerCE=%08x CC=%08x(EN=%u) CSTS=%08x(RDY=%u CFS=%u SHST=%u)%s\n",
              tick, uptimeMs(), changed ? " CHANGE" : " alive", cmd, lsta, lsta & 0xF, (lsta >> 4) & 0x3F, dsta, ue, ce,
              cc, cc & 1, csts, csts & 1, (csts >> 1) & 1, (csts >> 2) & 3,
              (mmio && csts == 0xFFFFFFFF) ? " **MMIO ALL-ONES**" : "");
    }
    haveLast = true;
    lastCmd = cmd; lastLnkSta = lsta; lastDevSta = dsta; lastCC = cc; lastCSTS = csts; lastUE = ue; lastCE = ce;
}

void YMTCProbe::onTimer(IOTimerEventSource *src) {
    sample();
    tick++;
    if (tick < 600) src->setTimeoutMS(tick < 120 ? 1000 : 10000);   // ~2 min at 1 Hz, then every 10 s
}

bool YMTCProbe::start(IOService *provider) {
    if (!super::start(provider)) return false;
    pci = OSDynamicCast(IOPCIDevice, provider);
    if (!pci) { super::stop(provider); return false; }

    IOLog("YMTCProbe: attached (passive, read-only)\n");
    dumpStatic();

    wl = IOWorkLoop::workLoop();
    timer = IOTimerEventSource::timerEventSource(this, OSMemberFunctionCast(IOTimerEventSource::Action, this, &YMTCProbe::onTimer));
    if (!wl || !timer || wl->addEventSource(timer) != kIOReturnSuccess) {
        releaseAll();
        super::stop(provider);
        return false;
    }
    timer->setTimeoutMS(1000);
    return true;
}

void YMTCProbe::releaseAll() {
    if (timer) {
        timer->cancelTimeout();
        if (wl) wl->removeEventSource(timer);
        timer->release();
        timer = nullptr;
    }
    if (wl) { wl->release(); wl = nullptr; }
    if (bar) { bar->release(); bar = nullptr; regs = nullptr; }
}

void YMTCProbe::stop(IOService *provider) {
    releaseAll();
    super::stop(provider);
}

void YMTCProbe::free() {
    releaseAll();
    super::free();
}
