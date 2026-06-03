cmake_minimum_required(VERSION 3.10)

# ----------------------- #
# Parse version from package.xml
# https://stackoverflow.com/questions/62464367/how-to-get-package-version-from-package-xml-in-cmake

file(READ ${CMAKE_CURRENT_SOURCE_DIR}/package.xml package_xml_str)
if(package_xml_str MATCHES "<version>([0-9]+\\.[0-9]+\\.[0-9]+)</version>")
  set(PACKAGE_VERSION "${CMAKE_MATCH_1}")
else()
  message(FATAL_ERROR "Could not parse project version from package.xml. Aborting.")
endif()

project(robot_description_common VERSION ${PACKAGE_VERSION})

find_package(ament_cmake REQUIRED)

if(BUILD_TESTING)
  find_package(ament_lint_auto REQUIRED)
  ament_lint_auto_find_test_dependencies()

  # robot_description_common ships only CMake macros (no C++ runtime code), so
  # the test verifies the version-parsing contract that every dependent package
  # relies on. It has no ROS/MoveIt dependency.
  find_package(ament_cmake_gtest REQUIRED)
  ament_add_gtest(test_version_contract test/test_version_contract.cpp)
  if(TARGET test_version_contract)
    target_compile_definitions(test_version_contract PRIVATE
      PACKAGE_XML_PATH="${CMAKE_CURRENT_SOURCE_DIR}/package.xml")
  endif()
endif()

ament_package(
  CONFIG_EXTRAS "robot_description_common-extras.cmake"
)

install(
  DIRECTORY cmake
  DESTINATION share/${PROJECT_NAME}
)
