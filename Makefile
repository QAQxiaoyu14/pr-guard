# Command-line kext build for x86_64. Run on macOS (the GitHub Actions macOS runner is fine).
# Verified elsewhere: the C++ and C sources compile to x86_64 Mach-O objects against MacKernelSDK headers,
# and the link closure is clean (only kernel-exported symbols stay undefined).
# NOT verified: the real ld64 -kext link below. It tries several flag variants and keeps every log in build/.
SDK     ?= MacKernelSDK
NAME    := YMTCProbe
ARCH    := x86_64
RES     := $(shell clang -print-resource-dir)
DEFS    := -DKERNEL -DKERNEL_PRIVATE -DDRIVER_PRIVATE -DAPPLE -DNeXT
COMMON  := -arch $(ARCH) -mmacosx-version-min=10.13 -mkernel -fno-builtin -fno-common -fno-stack-protector \
           -nostdinc $(DEFS) -I$(SDK)/Headers -isystem $(RES)/include -Os -Wall -Wno-deprecated-declarations
CXXFLAGS := $(COMMON) -std=c++14 -fno-exceptions -fno-rtti -fapple-kext -nostdinc++
SDKROOT := $(shell xcrun --show-sdk-path 2>/dev/null)
LD0     := -arch $(ARCH) -mmacosx-version-min=10.13 -nostdlib -Xlinker -kext \
           -L$(SDK)/Library/x86_64 -L$(SDK)/Library/universal -L$(SDKROOT)/usr/lib
OBJS    := build/$(NAME).o build/kmod_info.o
BUNDLE  := $(NAME).kext
OUT     := $(BUNDLE)/Contents/MacOS/$(NAME)

all: $(BUNDLE)

build/$(NAME).o: $(NAME).cpp
	@mkdir -p build
	clang++ $(CXXFLAGS) -c $< -o $@

build/kmod_info.o: kmod_info.c
	@mkdir -p build
	clang $(COMMON) -c $< -o $@

$(BUNDLE): $(OBJS) Info.plist
	rm -rf $(BUNDLE); mkdir -p $(BUNDLE)/Contents/MacOS
	clang++ $(LD0) $(OBJS) -lkmodc++ -lkmod -lcc_kext -o $(OUT) 2> build/link1.log \
	|| clang++ $(LD0) $(OBJS) -lkmodc++ -lkmod -o $(OUT) 2> build/link2.log \
	|| clang++ $(LD0) -Xlinker -undefined -Xlinker suppress $(OBJS) -lkmodc++ -lkmod -lcc_kext -o $(OUT) 2> build/link3.log \
	|| clang++ $(LD0) -Xlinker -undefined -Xlinker suppress $(OBJS) -lkmodc++ -lkmod -o $(OUT) 2> build/link4.log \
	|| clang++ $(LD0) -static -Xlinker -undefined -Xlinker suppress $(OBJS) -lkmodc++ -lkmod -o $(OUT) 2> build/link5.log \
	|| { echo "ALL LINK VARIANTS FAILED"; for f in build/link*.log; do echo "--- $$f"; cat $$f; done; exit 1; }
	cp Info.plist $(BUNDLE)/Contents/Info.plist
	@echo "Built $(BUNDLE)"

clean:
	rm -rf build $(BUNDLE)
