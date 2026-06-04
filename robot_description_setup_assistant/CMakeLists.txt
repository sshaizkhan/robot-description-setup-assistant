cmake_minimum_required(VERSION 3.10)
project(robot_description_setup_assistant)

find_package(ament_cmake REQUIRED)

# Data-only package: provides the robot catalog, images, and the web UI launch
# file. All Qt/RViz/MoveIt code was removed in favour of the web UI (see web/).
install(DIRECTORY launch DESTINATION share/${PROJECT_NAME})
install(DIRECTORY resources DESTINATION share/${PROJECT_NAME})
install(DIRECTORY config DESTINATION share/${PROJECT_NAME})

ament_package()
