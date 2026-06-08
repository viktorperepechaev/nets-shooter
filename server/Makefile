UWS := vendor/uWebSockets
CXX := g++
CXXFLAGS := -std=c++20 -O2 -DLIBUS_NO_SSL -I$(UWS)/src -I$(UWS)/uSockets/src
LDLIBS := -lz

all: server

$(UWS)/src/App.h:
	git clone --depth 1 --recursive https://github.com/uNetworking/uWebSockets.git $(UWS)

$(UWS)/uSockets/uSockets.a: $(UWS)/src/App.h
	cd $(UWS)/uSockets && gcc -c -O2 -DLIBUS_NO_SSL -Isrc src/*.c src/eventing/*.c src/crypto/*.c && ar rcs uSockets.a *.o

server: src/main.cpp $(UWS)/uSockets/uSockets.a
	$(CXX) $(CXXFLAGS) src/main.cpp $(UWS)/uSockets/uSockets.a $(LDLIBS) -o server

clean:
	rm -f server $(UWS)/uSockets/*.o $(UWS)/uSockets/uSockets.a

.PHONY: all clean
