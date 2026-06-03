// Copyright (c) 2026 Shahwaz Khan
// SPDX-License-Identifier: BSD-3-Clause
//
// Unit tests for RobotConfigManager: YAML loading, merging, querying,
// filtering, searching and package validation.
//
// RobotConfigManager is a QObject singleton but its behaviour is pure data
// processing (yaml-cpp + std containers). None of the exercised code paths
// touch MoveIt, so these tests are independent of whether MoveIt is in the
// build. The manager source (robot_config_manager.cpp) is compiled directly
// into this test executable so the test never links the package library and
// therefore never transitively pulls MoveIt.
//
// Notes on the code under test:
//  * loadFromFile() merges into the existing state (it does NOT clear first),
//    so the fixture clears state before every test for isolation.
//  * parseRobotConfig() only resolves image_path through the ROS package index
//    when an `image_path` key is present, so the fixtures intentionally omit
//    it to keep the tests free of installed-package assumptions.

#include <gtest/gtest.h>

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "robot_description_core_plugins/robot_config_manager.hpp"

using robot_description::core_plugins::RobotConfig;
using robot_description::core_plugins::RobotConfigManager;
using robot_description::core_plugins::RobotFilter;

namespace
{
// Counter to give each temp file a unique name within a test run without
// relying on randomness.
int g_temp_counter = 0;

std::filesystem::path writeTempYaml(const std::string& contents)
{
  std::filesystem::path dir = std::filesystem::path(::testing::TempDir()) / "rdsa_config_manager_tests";
  std::filesystem::create_directories(dir);
  std::filesystem::path file = dir / ("config_" + std::to_string(g_temp_counter++) + ".yaml");
  std::ofstream out(file);
  out << contents;
  out.close();
  return file;
}

// A representative, fully-populated catalog used by most of the query tests.
const char* kCatalogYaml = R"yaml(
categories:
  arm:
    display_name: "Robot Arm"
    description: "Articulated robot arms"
    manufacturer: "Various"
    website: "example.test/arm"
  mobile:
    display_name: "Mobile Base"
    description: "Wheeled mobile robots"

robots:
  ur5:
    display_name: "Universal Robots UR5"
    description: "A collaborative 6-DOF arm"
    urdf_package: "ur_description"
    category: "arm"
    specifications:
      degrees_of_freedom: 6
      payload_kg: 5.0
      reach_mm: 850.0
      collaborative: true
      mounting: ["floor", "ceiling"]
    required_packages: ["ur_description"]
    tags: ["collaborative", "welding"]
  panda:
    display_name: "Franka Panda"
    description: "A 7-DOF research arm"
    urdf_package: "franka_description"
    category: "arm"
    specifications:
      degrees_of_freedom: 7
      payload_kg: 3.0
      reach_mm: 855.0
      collaborative: true
    tags: ["research"]
  kr10:
    display_name: "KUKA KR10"
    description: "An industrial 6-DOF arm"
    urdf_package: "kuka_description"
    category: "arm"
    specifications:
      degrees_of_freedom: 6
      payload_kg: 10.0
      reach_mm: 1100.0
      collaborative: false
    tags: ["industrial", "welding"]
  rover:
    display_name: "Field Rover"
    description: "A four wheel mobile base"
    urdf_package: "rover_description"
    category: "mobile"
    specifications:
      degrees_of_freedom: 4
      payload_kg: 50.0
      reach_mm: 1.0
    required_packages: ["rover_description"]
    tags: ["outdoor"]
)yaml";

class RobotConfigManagerTest : public ::testing::Test
{
protected:
  void SetUp() override
  {
    RobotConfigManager::getInstance().clearConfigurations();
  }
  void TearDown() override
  {
    RobotConfigManager::getInstance().clearConfigurations();
  }

  RobotConfigManager& mgr() { return RobotConfigManager::getInstance(); }

  void loadCatalog()
  {
    ASSERT_TRUE(mgr().loadFromFile(writeTempYaml(kCatalogYaml)));
  }

  static std::vector<std::string> ids(const std::vector<RobotConfig>& robots)
  {
    std::vector<std::string> out;
    out.reserve(robots.size());
    for (const auto& r : robots)
      out.push_back(r.id);
    return out;
  }

  static bool contains(const std::vector<RobotConfig>& robots, const std::string& id)
  {
    return std::any_of(robots.begin(), robots.end(), [&](const RobotConfig& r) { return r.id == id; });
  }
};

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------
TEST_F(RobotConfigManagerTest, LoadNonexistentFileFails)
{
  EXPECT_FALSE(mgr().loadFromFile("/no/such/path/robots.yaml"));
  EXPECT_TRUE(mgr().getAllRobots().empty());
}

TEST_F(RobotConfigManagerTest, LoadMalformedYamlFails)
{
  auto path = writeTempYaml("robots: [this is : not valid yaml :::");
  EXPECT_FALSE(mgr().loadFromFile(path));
}

TEST_F(RobotConfigManagerTest, LoadValidCatalogSucceeds)
{
  loadCatalog();
  EXPECT_EQ(mgr().getAllRobots().size(), 4u);
}

TEST_F(RobotConfigManagerTest, InvalidRobotEntriesAreSkipped)
{
  // "nopkg" has no urdf_package -> RobotConfig::isValid() == false -> skipped.
  const char* yaml = R"yaml(
robots:
  good:
    display_name: "Good Robot"
    urdf_package: "good_description"
  nopkg:
    display_name: "Missing Package"
)yaml";
  ASSERT_TRUE(mgr().loadFromFile(writeTempYaml(yaml)));
  auto robots = mgr().getAllRobots();
  ASSERT_EQ(robots.size(), 1u);
  EXPECT_EQ(robots.front().id, "good");
}

TEST_F(RobotConfigManagerTest, ParsesAllRobotFields)
{
  loadCatalog();
  RobotConfig ur5 = mgr().getRobotById("ur5");
  EXPECT_EQ(ur5.id, "ur5");
  EXPECT_EQ(ur5.display_name, "Universal Robots UR5");
  EXPECT_EQ(ur5.urdf_package, "ur_description");
  EXPECT_EQ(ur5.category, "arm");
  EXPECT_EQ(ur5.specifications.degrees_of_freedom, 6);
  EXPECT_DOUBLE_EQ(ur5.specifications.payload_kg, 5.0);
  EXPECT_DOUBLE_EQ(ur5.specifications.reach_mm, 850.0);
  EXPECT_TRUE(ur5.specifications.collaborative);
  ASSERT_EQ(ur5.specifications.mounting_options.size(), 2u);
  EXPECT_EQ(ur5.specifications.mounting_options[0], "floor");
  ASSERT_EQ(ur5.required_packages.size(), 1u);
  EXPECT_EQ(ur5.required_packages[0], "ur_description");
  EXPECT_EQ(ur5.tags.size(), 2u);
}

TEST_F(RobotConfigManagerTest, MissingOptionalFieldsGetDefaults)
{
  const char* yaml = R"yaml(
robots:
  bare:
    display_name: "Bare"
    urdf_package: "bare_description"
)yaml";
  ASSERT_TRUE(mgr().loadFromFile(writeTempYaml(yaml)));
  RobotConfig bare = mgr().getRobotById("bare");
  EXPECT_EQ(bare.category, "default");  // default applied when category absent
  EXPECT_EQ(bare.description, "");
  EXPECT_EQ(bare.specifications.degrees_of_freedom, 0);
  EXPECT_TRUE(bare.tags.empty());
}

// ---------------------------------------------------------------------------
// Querying
// ---------------------------------------------------------------------------
TEST_F(RobotConfigManagerTest, GetAllRobotsSortedByDisplayName)
{
  loadCatalog();
  auto robots = mgr().getAllRobots();
  std::vector<std::string> names;
  for (const auto& r : robots)
    names.push_back(r.display_name);
  EXPECT_TRUE(std::is_sorted(names.begin(), names.end()));
}

TEST_F(RobotConfigManagerTest, GetRobotByIdUnknownReturnsEmpty)
{
  loadCatalog();
  RobotConfig missing = mgr().getRobotById("does_not_exist");
  EXPECT_TRUE(missing.id.empty());
  EXPECT_FALSE(missing.isValid());
}

TEST_F(RobotConfigManagerTest, GetRobotsByCategory)
{
  loadCatalog();
  auto arms = mgr().getRobotsByCategory("arm");
  EXPECT_EQ(arms.size(), 3u);
  for (const auto& r : arms)
    EXPECT_EQ(r.category, "arm");

  auto mobile = mgr().getRobotsByCategory("mobile");
  EXPECT_EQ(mobile.size(), 1u);
  EXPECT_EQ(mobile.front().id, "rover");

  EXPECT_TRUE(mgr().getRobotsByCategory("nonexistent").empty());
}

TEST_F(RobotConfigManagerTest, GetCategoriesSortedAndLookup)
{
  loadCatalog();
  auto cats = mgr().getCategories();
  ASSERT_EQ(cats.size(), 2u);
  // Sorted by display_name: "Mobile Base" < "Robot Arm"
  EXPECT_EQ(cats[0].id, "mobile");
  EXPECT_EQ(cats[1].id, "arm");

  auto arm_info = mgr().getCategoryInfo("arm");
  EXPECT_EQ(arm_info.display_name, "Robot Arm");
  EXPECT_EQ(arm_info.manufacturer, "Various");

  EXPECT_TRUE(mgr().getCategoryInfo("nope").id.empty());
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------
TEST_F(RobotConfigManagerTest, EmptyFilterReturnsAll)
{
  loadCatalog();
  RobotFilter empty;
  ASSERT_TRUE(empty.isEmpty());
  EXPECT_EQ(mgr().filterRobots(empty).size(), 4u);
}

TEST_F(RobotConfigManagerTest, FilterByCategory)
{
  loadCatalog();
  RobotFilter f;
  f.category = "mobile";
  auto result = mgr().filterRobots(f);
  ASSERT_EQ(result.size(), 1u);
  EXPECT_EQ(result.front().id, "rover");
}

TEST_F(RobotConfigManagerTest, FilterByPayloadRange)
{
  loadCatalog();
  RobotFilter f;
  f.min_payload = 5.0;   // excludes panda (3.0)
  f.max_payload = 10.0;  // excludes rover (50.0)
  auto result = mgr().filterRobots(f);
  // ur5 (5.0) and kr10 (10.0) qualify.
  EXPECT_EQ(result.size(), 2u);
  EXPECT_TRUE(contains(result, "ur5"));
  EXPECT_TRUE(contains(result, "kr10"));
}

TEST_F(RobotConfigManagerTest, FilterByReachRange)
{
  loadCatalog();
  RobotFilter f;
  f.min_reach = 1000.0;  // only kr10 (1100) qualifies
  auto result = mgr().filterRobots(f);
  ASSERT_EQ(result.size(), 1u);
  EXPECT_EQ(result.front().id, "kr10");
}

TEST_F(RobotConfigManagerTest, FilterByDegreesOfFreedom)
{
  loadCatalog();
  RobotFilter f;
  f.degrees_of_freedom = 7;  // only panda
  auto result = mgr().filterRobots(f);
  ASSERT_EQ(result.size(), 1u);
  EXPECT_EQ(result.front().id, "panda");
}

TEST_F(RobotConfigManagerTest, FilterCollaborativeOnly)
{
  loadCatalog();
  RobotFilter f;
  f.collaborative_only = true;  // ur5 + panda are collaborative; kr10 is not
  auto result = mgr().filterRobots(f);
  EXPECT_EQ(result.size(), 2u);
  EXPECT_TRUE(contains(result, "ur5"));
  EXPECT_TRUE(contains(result, "panda"));
  EXPECT_FALSE(contains(result, "kr10"));
}

TEST_F(RobotConfigManagerTest, FilterByRequiredTagsRequiresAll)
{
  loadCatalog();
  RobotFilter f;
  f.required_tags = {"welding"};  // ur5 + kr10
  auto result = mgr().filterRobots(f);
  EXPECT_EQ(result.size(), 2u);
  EXPECT_TRUE(contains(result, "ur5"));
  EXPECT_TRUE(contains(result, "kr10"));

  // Requiring BOTH tags narrows to the single robot that has both.
  f.required_tags = {"welding", "industrial"};
  result = mgr().filterRobots(f);
  ASSERT_EQ(result.size(), 1u);
  EXPECT_EQ(result.front().id, "kr10");
}

TEST_F(RobotConfigManagerTest, FilterBySearchTextField)
{
  loadCatalog();
  RobotFilter f;
  f.search_text = "kuka";  // matches kr10 description/name
  auto result = mgr().filterRobots(f);
  ASSERT_EQ(result.size(), 1u);
  EXPECT_EQ(result.front().id, "kr10");
}

TEST_F(RobotConfigManagerTest, FilterCombinesCriteriaConjunctively)
{
  loadCatalog();
  RobotFilter f;
  f.category = "arm";
  f.collaborative_only = true;
  f.min_payload = 4.0;  // panda is 3.0 -> excluded; ur5 5.0 stays
  auto result = mgr().filterRobots(f);
  ASSERT_EQ(result.size(), 1u);
  EXPECT_EQ(result.front().id, "ur5");
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------
TEST_F(RobotConfigManagerTest, SearchEmptyTermReturnsAll)
{
  loadCatalog();
  EXPECT_EQ(mgr().searchRobots("").size(), 4u);
}

TEST_F(RobotConfigManagerTest, SearchIsCaseInsensitive)
{
  loadCatalog();
  EXPECT_EQ(mgr().searchRobots("PANDA").size(), 1u);
  EXPECT_EQ(mgr().searchRobots("panda").size(), 1u);
}

TEST_F(RobotConfigManagerTest, SearchMatchesMultipleFields)
{
  loadCatalog();
  // tag match
  EXPECT_TRUE(contains(mgr().searchRobots("welding"), "ur5"));
  // category match: every arm carries category "arm", so all three match
  EXPECT_EQ(mgr().searchRobots("arm").size(), 3u);
  // package-name match
  EXPECT_TRUE(contains(mgr().searchRobots("rover_description"), "rover"));
  // description match
  EXPECT_TRUE(contains(mgr().searchRobots("mobile base"), "rover"));
}

TEST_F(RobotConfigManagerTest, SearchNoMatchReturnsEmpty)
{
  loadCatalog();
  EXPECT_TRUE(mgr().searchRobots("zzz_no_such_robot").empty());
}

// ---------------------------------------------------------------------------
// Package validation
// ---------------------------------------------------------------------------
TEST_F(RobotConfigManagerTest, MissingPackagesReported)
{
  RobotConfig robot;
  robot.id = "x";
  robot.display_name = "X";
  robot.urdf_package = "x_description";
  robot.required_packages = {"definitely_not_a_real_ros_package_xyz"};

  auto missing = mgr().getMissingPackages(robot);
  ASSERT_EQ(missing.size(), 1u);
  EXPECT_EQ(missing.front(), "definitely_not_a_real_ros_package_xyz");
  EXPECT_FALSE(mgr().validateRobotPackages(robot));
}

TEST_F(RobotConfigManagerTest, NoRequiredPackagesValidatesTrue)
{
  RobotConfig robot;
  robot.required_packages.clear();
  EXPECT_TRUE(mgr().getMissingPackages(robot).empty());
  EXPECT_TRUE(mgr().validateRobotPackages(robot));
}

// ---------------------------------------------------------------------------
// State management & multi-file merge
// ---------------------------------------------------------------------------
TEST_F(RobotConfigManagerTest, ClearConfigurationsEmptiesState)
{
  loadCatalog();
  ASSERT_FALSE(mgr().getAllRobots().empty());
  mgr().clearConfigurations();
  EXPECT_TRUE(mgr().getAllRobots().empty());
  EXPECT_TRUE(mgr().getCategories().empty());
}

TEST_F(RobotConfigManagerTest, LoadFromFilesMergesAndTracksSources)
{
  const char* file_a = R"yaml(
robots:
  a:
    display_name: "Alpha"
    urdf_package: "a_description"
)yaml";
  const char* file_b = R"yaml(
robots:
  b:
    display_name: "Beta"
    urdf_package: "b_description"
)yaml";
  auto pa = writeTempYaml(file_a);
  auto pb = writeTempYaml(file_b);

  ASSERT_TRUE(mgr().loadFromFiles({ pa, pb }));
  auto robots = mgr().getAllRobots();
  EXPECT_EQ(robots.size(), 2u);
  EXPECT_TRUE(contains(robots, "a"));
  EXPECT_TRUE(contains(robots, "b"));

  auto sources = mgr().getLoadedConfigSources();
  EXPECT_EQ(sources.size(), 2u);
}

TEST_F(RobotConfigManagerTest, LoadFromFilesClearsPreviousState)
{
  loadCatalog();
  ASSERT_EQ(mgr().getAllRobots().size(), 4u);

  const char* small = R"yaml(
robots:
  only:
    display_name: "Only One"
    urdf_package: "only_description"
)yaml";
  ASSERT_TRUE(mgr().loadFromFiles({ writeTempYaml(small) }));
  // loadFromFiles() clears before loading, so the catalog is gone.
  auto robots = mgr().getAllRobots();
  ASSERT_EQ(robots.size(), 1u);
  EXPECT_EQ(robots.front().id, "only");
}

}  // namespace

int main(int argc, char** argv)
{
  ::testing::InitGoogleTest(&argc, argv);
  return RUN_ALL_TESTS();
}
