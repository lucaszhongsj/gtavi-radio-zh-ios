cmake_minimum_required(VERSION 3.16)
project(recognize LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
set(CMAKE_CXX_FLAGS_RELEASE "-O2")

# 上游内核头文件缺少 <cstdint>，Apple 工具链隐式包含、Linux GCC 不会
set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -include cstdint -include cstddef")

# 引擎内核（由 fetch_engine.sh 拉到 engine/vendor）
set(ENGINE_VENDOR ${CMAKE_CURRENT_SOURCE_DIR}/../engine/vendor)
file(GLOB ENGINE_SRC ${ENGINE_VENDOR}/*.cpp)

if(NOT ENGINE_SRC)
  message(FATAL_ERROR "engine/vendor 为空，请先运行 scripts/fetch_engine.sh")
endif()

add_executable(recognize
  main.cpp
  gamesub_c_api_linux.cpp
  ${ENGINE_SRC}
)

target_include_directories(recognize PRIVATE ${ENGINE_VENDOR} ${CMAKE_CURRENT_SOURCE_DIR}/../engine)
target_link_libraries(recognize PRIVATE pthread sqlite3 z)
